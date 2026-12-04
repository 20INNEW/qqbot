import { createHash, randomUUID } from 'node:crypto';
import type { SqlDb, SqlValue } from '../db/sql.js';
import {
  groupFileHits,
  groupFileNameHits,
  type FileRef,
  type GroupFileHit,
  type GroupFileRow,
  type ParseStatus,
} from './rows.js';
import { normalizeGroupFileText } from './normalize.js';
import { GROUP_FILE_SQL_LIMITS, groupFileNameArgs, groupFileNameSql, groupFileQuery, groupFileSearchArgs, groupFileSearchSql, type GroupFileSearchFilter } from './query.js';
import type { GroupFileBucket } from './bucket.js';

/**
 * Group file metadata on D1 and bytes on R2 (#331). Writes are conditional statements, not an
 * interactive transaction. Search is the trigram MATCH statement, plus the file-name and newest-files
 * statement of #965 on the group's own rows.
 */
const ROW = `id, group_id AS groupId, uploader, message_id AS messageId, file_id AS fileId, name, size, sha256, status, parse, error, uploaded_at AS uploadedAt, stored_at AS storedAt`;

export class RemoteGroupFileStore {
  constructor(readonly sql: SqlDb, readonly bucket: GroupFileBucket, private now = () => new Date()) {}

  async record(ref: FileRef, status: 'pending' | 'oversize'): Promise<{ row: GroupFileRow; created: boolean }> {
    const id = randomUUID();
    const inserted = await this.sql.prepare(
      `INSERT OR IGNORE INTO group_files (id, group_id, uploader, message_id, file_id, name, size, status, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, ref.groupId, ref.uploader, ref.messageId, ref.fileId, ref.name, ref.size, status, this.now().toISOString()).run();
    const row = await this.one(ref.groupId, ref.messageId, ref.fileId);
    return { row, created: inserted.changes > 0 };
  }

  /** Upload first, then mark the row. A recall that won the race drops the object again. */
  async store(id: string, bytes: Uint8Array): Promise<GroupFileRow | undefined> {
    const row = await this.byId(id);
    if (!row || row.status !== 'pending') return;
    if (bytes.length !== row.size) throw new Error('size_mismatch');
    const sha = sha256(bytes);
    await this.bucket.putIfAbsent(row.groupId, sha, bytes);
    const updated = await this.sql.prepare(
      `UPDATE group_files SET status = 'stored', sha256 = ?, stored_at = ?, error = NULL WHERE id = ? AND status = 'pending'`,
    ).bind(sha, this.now().toISOString(), id).run();
    if (updated.changes === 0) {
      if (!(await this.storedBlob(row.groupId, sha))) await this.bucket.deleteIfUnreferenced(row.groupId, sha);
      return;
    }
    return this.byId(id);
  }

  async fail(id: string, code: string): Promise<void> {
    await this.sql.prepare(`UPDATE group_files SET status = 'failed', error = ? WHERE id = ? AND status = 'pending'`).bind(code.slice(0, 64), id).run();
  }

  async savePages(id: string, parse: Exclude<ParseStatus, 'none'>, pages: string[] = []): Promise<void> {
    pages = pages.map(normalizeGroupFileText);
    const row = await this.byId(id);
    const stmts = [
      this.sql.prepare(`DELETE FROM group_file_pages WHERE row_id = ?`).bind(id),
      this.sql.prepare(`DELETE FROM group_file_fts WHERE row_id = ?`).bind(id),
    ];
    pages.forEach((text, idx) => stmts.push(this.sql.prepare(`INSERT INTO group_file_pages (row_id, idx, text) VALUES (?, ?, ?)`).bind(id, idx, text)));
    if (row?.status === 'stored') {
      stmts.push(this.sql.prepare(`INSERT INTO group_file_fts (text, row_id, group_id, idx) VALUES (?, ?, ?, ?)`).bind(normalizeGroupFileText(row.name), id, row.groupId, -1));
      pages.forEach((text, idx) => stmts.push(this.sql.prepare(`INSERT INTO group_file_fts (text, row_id, group_id, idx) VALUES (?, ?, ?, ?)`).bind(text, id, row.groupId, idx)));
    }
    stmts.push(this.sql.prepare(`UPDATE group_files SET parse = ? WHERE id = ? AND status = 'stored'`).bind(parse, id));
    for (let i = 0; i < stmts.length; i += GROUP_FILE_SQL_LIMITS.statements) await this.sql.batch(stmts.slice(i, i + GROUP_FILE_SQL_LIMITS.statements));
  }

  async get(groupId: number, id: string): Promise<GroupFileRow | undefined> {
    return (await this.sql.prepare(`SELECT ${ROW} FROM group_files WHERE id = ? AND group_id = ?`).bind(id, groupId).first<GroupFileRow>()) ?? undefined;
  }

  async list(groupId: number, limit = 50): Promise<GroupFileRow[]> {
    return this.sql.prepare(`SELECT ${ROW} FROM group_files WHERE group_id = ? AND status NOT IN ('recalled', 'deleted') ORDER BY uploaded_at DESC LIMIT ?`).bind(groupId, limit).all<GroupFileRow>();
  }

  /**
   * FTS5 MATCH scoped by group id, with optional uploader and time bounds (#166). Two-character terms
   * match the file name; no terms lists the newest stored files (#965, groupFileQuery).
   */
  async search(groupId: number, terms: readonly string[], limit = 10, filter?: GroupFileSearchFilter): Promise<GroupFileHit[]> {
    const query = groupFileQuery(terms);
    if (!query) return [];
    if (query.kind !== 'match') {
      const names = query.kind === 'name' ? query.name : [];
      const listed = groupFileNameArgs(groupId, names, limit, filter);
      if (!listed) return [];
      return groupFileNameHits(await this.sql.prepare(groupFileNameSql('group_files', ROW, names.length)).bind(...listed.args).all<GroupFileRow>(), names);
    }
    const plan = groupFileSearchArgs(groupId, query.index, limit, filter);
    if (!plan) return [];
    const found = await this.sql.prepare(groupFileSearchSql('group_file_fts', 'group_files')).bind(...plan.args).all<{ id: string; idx: number; text: string }>();
    const rows: GroupFileRow[] = [];
    const seen = new Set<string>();
    for (const hit of found) {
      if (seen.has(hit.id)) continue;
      seen.add(hit.id);
      const row = await this.get(groupId, hit.id);
      if (row) rows.push(row);
    }
    return groupFileHits(rows, found, query.index, plan.cap, query.name);
  }

  async bytesForResend(groupId: number, id: string): Promise<{ name: string; bytes: Buffer } | undefined> {
    const row = await this.get(groupId, id);
    if (!row || row.status !== 'stored' || !row.sha256) return;
    const bytes = await this.bucket.get(groupId, row.sha256);
    return bytes ? { name: row.name, bytes: Buffer.from(bytes) } : undefined;
  }

  async pages(groupId: number, id: string): Promise<string[]> {
    if ((await this.get(groupId, id))?.status !== 'stored') return [];
    return (await this.sql.prepare(`SELECT text FROM group_file_pages WHERE row_id = ? ORDER BY idx`).bind(id).all<{ text: string }>()).map(p => normalizeGroupFileText(p.text));
  }

  async pending(): Promise<GroupFileRow[]> {
    return this.sql.prepare(`SELECT ${ROW} FROM group_files WHERE status = 'pending' ORDER BY uploaded_at`).all<GroupFileRow>();
  }

  async totalBytes(): Promise<number> {
    const row = await this.sql.prepare(`SELECT COALESCE(SUM(size), 0) AS total FROM (SELECT DISTINCT group_id, sha256, size FROM group_files WHERE status = 'stored')`).first<{ total: number }>();
    return Number(row?.total ?? 0);
  }

  async recall(groupId: number, messageId: string): Promise<number> {
    return this.remove(`group_id = ? AND message_id = ?`, [groupId, messageId], 'recalled');
  }

  async delete(groupId: number, id: string): Promise<boolean> {
    return (await this.remove(`group_id = ? AND id = ?`, [groupId, id], 'deleted')) > 0;
  }

  private async remove(where: string, args: SqlValue[], status: 'recalled' | 'deleted'): Promise<number> {
    const rows = await this.sql.prepare(`SELECT ${ROW} FROM group_files WHERE ${where} AND status NOT IN ('recalled', 'deleted')`).bind(...args).all<GroupFileRow>();
    for (const row of rows) {
      await this.sql.batch([
        this.sql.prepare(`UPDATE group_files SET status = ?, parse = 'none' WHERE id = ?`).bind(status, row.id),
        this.sql.prepare(`DELETE FROM group_file_pages WHERE row_id = ?`).bind(row.id),
        this.sql.prepare(`DELETE FROM group_file_fts WHERE row_id = ?`).bind(row.id),
      ]);
      if (row.sha256 && !(await this.storedBlob(row.groupId, row.sha256))) await this.bucket.deleteIfUnreferenced(row.groupId, row.sha256);
    }
    return rows.length;
  }

  private async storedBlob(groupId: number, sha: string): Promise<boolean> {
    const row = await this.sql.prepare(`SELECT 1 AS n FROM group_files WHERE group_id = ? AND sha256 = ? AND status = 'stored' LIMIT 1`).bind(groupId, sha).first();
    return !!row;
  }

  private async byId(id: string): Promise<GroupFileRow | undefined> {
    return (await this.sql.prepare(`SELECT ${ROW} FROM group_files WHERE id = ?`).bind(id).first<GroupFileRow>()) ?? undefined;
  }

  private async one(groupId: number, messageId: string, fileId: string): Promise<GroupFileRow> {
    const row = await this.sql.prepare(`SELECT ${ROW} FROM group_files WHERE group_id = ? AND message_id = ? AND file_id = ?`).bind(groupId, messageId, fileId).first<GroupFileRow>();
    if (!row) throw new Error('group file row missing');
    return row;
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
