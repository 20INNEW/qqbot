import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { SqlValue } from '../db/sql.js';
import { kvDeleteSql, kvUpsertSql } from '../db/kv-state.js';

/**
 * The SQL behind an entry mutation (#335).
 */
export type Stmt = { sql: string; params: SqlValue[] };

const PER_STATEMENT = 50;

/** Several short rows per statement, so one distill batch stays inside the endpoint's statement cap. */
function insertValues(table: string, width: number, rows: SqlValue[][]): Stmt[] {
  const n = Math.max(1, Math.floor(PER_STATEMENT / width));
  const tuple = `(${Array(width).fill('?').join(',')})`;
  const out: Stmt[] = [];
  for (let i = 0; i < rows.length; i += n) {
    const part = rows.slice(i, i + n);
    out.push({ sql: `INSERT INTO ${table} VALUES ${part.map(() => tuple).join(',')}`, params: part.flat() });
  }
  return out;
}

export function runStatements(db: DatabaseSync, stmts: Stmt[]): void {
  for (const s of stmts) db.prepare(s.sql).run(...(s.params as SQLInputValue[]));
}

type UpsertInput = {
  id: string;
  title: string;
  conclusion: string;
  points: string[];
  type: string;
  discussion?: unknown;
  topicId?: string | null;
  step?: number | null;
  asOf: string;
  mayExpire: boolean;
  sourceIds: string[];
  relatedIds?: string[];
};

/** Same writes as EntryStore.upsert, without the read or the validation. `existingStatus` undefined means insert. */
export function upsertStatements(input: UpsertInput, revision: string, now: string, existingStatus: string | undefined, opts: { status?: string; reReview?: boolean } = {}): Stmt[] {
  const status = opts.status ?? (existingStatus !== undefined ? (opts.reReview !== false && existingStatus === 'published' ? 'draft' : existingStatus) : 'draft');
  const cols: SqlValue[] = [input.title, input.conclusion, JSON.stringify(input.points), input.type, input.discussion ? JSON.stringify(input.discussion) : null, input.topicId ?? null, input.step ?? null, input.asOf, input.mayExpire ? 1 : 0, status];
  const stmts: Stmt[] = [existingStatus !== undefined
    ? { sql: 'UPDATE entries SET title=?, conclusion=?, points=?, type=?, discussion=?, topic_id=?, step=?, as_of=?, may_expire=?, status=?, updated_at=? WHERE id=?', params: [...cols, now, input.id] }
    : { sql: 'INSERT INTO entries(title,conclusion,points,type,discussion,topic_id,step,as_of,may_expire,status,created_at,updated_at,id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', params: [...cols, now, now, input.id] }];
  stmts.push({ sql: 'DELETE FROM entry_sources WHERE entry_id=?', params: [input.id] });
  stmts.push(...insertValues('entry_sources', 2, [...new Set(input.sourceIds)].map(s => [input.id, s])));
  if (input.relatedIds) {
    stmts.push({ sql: 'DELETE FROM entry_related WHERE entry_id=?', params: [input.id] });
    for (const r of new Set(input.relatedIds)) if (r !== input.id) stmts.push({ sql: 'INSERT INTO entry_related SELECT ?, id FROM entries WHERE id=?', params: [input.id, r] });
  }
  stmts.push({ sql: 'INSERT INTO entry_revisions(entry_id,at,summary) VALUES (?,?,?)', params: [input.id, now, revision] });
  stmts.push({ sql: 'DELETE FROM entries_fts WHERE entry_id=?', params: [input.id] });
  stmts.push({ sql: 'INSERT INTO entries_fts VALUES (?,?)', params: [input.id, [input.title, input.conclusion, ...input.points].join('\n')] });
  return stmts;
}

export function pendingStatements(id: string, payload: string, summary: string, now: string): Stmt[] {
  return [{ sql: 'UPDATE entries SET pending_payload=?, pending_summary=?, pending_at=? WHERE id=?', params: [payload, summary, now, id] }];
}

export function deletePending(id: string): Stmt {
  return { sql: 'UPDATE entries SET pending_payload=NULL, pending_summary=NULL, pending_at=NULL WHERE id=?', params: [id] };
}

export function setStatusStatement(id: string, status: string, now: string): Stmt {
  return { sql: 'UPDATE entries SET status=?, updated_at=? WHERE id=?', params: [status, now, id] };
}

/**
 * Review history (#729): every status change also writes a revision whose summary starts with
 * REVIEW_PREFIX. Revisions are public (整理记录), so both public projections drop these rows.
 */
export const REVIEW_PREFIX = '审核：';
export const REVIEW_LOG = {
  publish: '审核：人工发布', autoPublish: '审核：自动发布', restore: '审核：恢复',
  hide: '审核：撤下', unpublish: '审核：不公开', draft: '审核：退回草稿',
} as const;
export const isReviewLog = (summary: string) => summary.startsWith(REVIEW_PREFIX);

export function reviewSummary(from: string, to: string, opts: { auto?: boolean } = {}): string {
  if (to === 'published') return opts.auto ? REVIEW_LOG.autoPublish : from === 'hidden' ? REVIEW_LOG.restore : REVIEW_LOG.publish;
  if (to === 'hidden') return from === 'published' ? REVIEW_LOG.hide : REVIEW_LOG.unpublish;
  return REVIEW_LOG.draft;
}

/** A status change and its review record, in one batch. */
export function reviewStatements(id: string, from: string, to: string, now: string, opts: { auto?: boolean } = {}): Stmt[] {
  return [setStatusStatement(id, to, now), { sql: 'INSERT INTO entry_revisions(entry_id,at,summary) VALUES (?,?,?)', params: [id, now, reviewSummary(from, to, opts)] }];
}

/** How the entry was last published. Entries published before #729 have no record; all of those were published by hand. */
export function publishMethod(revisions: readonly { summary: string }[]): 'auto' | 'manual' {
  for (let i = revisions.length - 1; i >= 0; i--) {
    const s = revisions[i].summary;
    if (s === REVIEW_LOG.autoPublish) return 'auto';
    if (s === REVIEW_LOG.publish || s === REVIEW_LOG.restore) return 'manual';
  }
  return 'manual';
}

export function setStateStatement(key: string, value: string | undefined, now?: string): Stmt {
  return value === undefined
    ? kvDeleteSql('distill', key)
    : kvUpsertSql('distill', key, value, now);
}

/** Admin pick. `unfeature` only clears the flag; confirm and reject also record the decision. */
export function decidePickStatements(entryId: string, decision: 'confirm' | 'reject' | 'unfeature', now: string): Stmt[] {
  if (decision === 'unfeature') return [{ sql: 'UPDATE entries SET featured=0 WHERE id=?', params: [entryId] }];
  const value = decision === 'confirm' ? 'confirmed' : 'rejected';
  return [{
    sql: "UPDATE entries SET nomination_reason=COALESCE(nomination_reason, '管理员直接精选'), nominated_at=COALESCE(nominated_at, ?), nomination_decision=?, nomination_decided_at=?, featured=? WHERE id=?",
    params: [now, value, now, decision === 'confirm' ? 1 : 0, entryId],
  }];
}

export function nominateStatements(picks: { entryId: string; reason: string }[], at: string, today: string): Stmt[] {
  const stmts: Stmt[] = picks.map(p => ({
    sql: 'UPDATE entries SET nomination_reason=?, nominated_at=? WHERE id=? AND nominated_at IS NULL',
    params: [p.reason, at, p.entryId],
  }));
  stmts.push(setStateStatement('picks_last_day', today));
  return stmts;
}

/** Catalog fix: point `step` at the same child. No revision, no status change. */
export function reindexStatements(rows: { id: string; step: number | null }[], pending: { entry_id: string; payload: string }[], topicId: string, stepMap: ReadonlyMap<number, number | null>, moveTo?: string): Stmt[] {
  const nextTopic = moveTo ?? topicId;
  const stepOf = (step: number | null | undefined) => step == null ? null : (stepMap.has(step) ? stepMap.get(step)! : null);
  const stmts: Stmt[] = rows.map(row => ({ sql: 'UPDATE entries SET topic_id=?, step=? WHERE id=?', params: [nextTopic, stepOf(row.step), row.id] }));
  for (const row of pending) {
    const input = JSON.parse(row.payload) as { topicId?: string | null; step?: number | null };
    if (input.topicId !== topicId) continue;
    input.topicId = nextTopic;
    input.step = stepOf(input.step);
    stmts.push({ sql: 'UPDATE entries SET pending_payload=? WHERE id=? AND pending_at IS NOT NULL', params: [JSON.stringify(input), row.entry_id] });
  }
  return stmts;
}
