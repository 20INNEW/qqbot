import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { d1Sql, type SqlDb, type SqlStatement, type SqlValue } from '../src/db/sql.js';
import { fakeD1 } from './fake-d1.js';
import { type GroupFileBucket } from '../src/group-files/bucket.js';
import { RemoteGroupFileStore } from '../src/group-files/remote-store.js';
import { groupFileDownloadErrorCode } from '../src/group-files/error-code.js';
import { ftsMatchQuery, groupFileNameSql, groupFileSearchSql, groupFileObjectKey } from '../src/group-files/query.js';

class GroupFileObjectError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

const G = 10, OTHER = 20;
const SCHEMA = fs.readFileSync(new URL('../gateway/migrations/0008_group_files.sql', import.meta.url), 'utf8');

function memoryBucket(): GroupFileBucket & { objects: Map<string, { bytes: Uint8Array; sha: string }> } {
  const objects = new Map<string, { bytes: Uint8Array; sha: string }>();
  return {
    objects,
    async head(groupId, sha) {
      const found = objects.get(groupFileObjectKey(groupId, sha) ?? '');
      return found ? { sha256: found.sha, size: found.bytes.byteLength } : null;
    },
    async putIfAbsent(groupId, sha, bytes) {
      const key = groupFileObjectKey(groupId, sha);
      if (!key) throw new GroupFileObjectError('bad key', 'unavailable');
      const existing = objects.get(key);
      if (existing) {
        if (existing.sha === sha && existing.bytes.byteLength === bytes.byteLength) return 'exists';
        throw new GroupFileObjectError('checksum mismatch', 'checksum-mismatch');
      }
      objects.set(key, { bytes: new Uint8Array(bytes), sha });
      return 'stored';
    },
    async get(groupId, sha) {
      return objects.get(groupFileObjectKey(groupId, sha) ?? '')?.bytes ?? null;
    },
    async deleteIfUnreferenced(groupId, sha) {
      objects.delete(groupFileObjectKey(groupId, sha) ?? '');
      return 'deleted';
    },
  };
}

function openD1(): { db: DatabaseSync; sql: SqlDb } {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  return { db, sql: d1Sql(fakeD1(db)) };
}

test('search SQL is FTS5 MATCH and the endpoint refuses LIKE', () => {
  const sql = groupFileSearchSql('group_file_fts', 'group_files');
  assert.match(sql, /group_file_fts MATCH \?/);
  assert.equal(/\blike\b/i.test(sql), false);
  assert.match(groupFileNameSql('group_files', 'id', 2), /group_id = \? AND .*instr\(lower\(name\), \?\) > 0 AND instr\(lower\(name\), \?\) > 0 ORDER BY uploaded_at DESC LIMIT \?$/);
  assert.equal(ftsMatchQuery(['系统设计']), '"系统设计"');
  assert.equal(ftsMatchQuery(['笔']), '"笔"');
  assert.equal(ftsMatchQuery(undefined), undefined);
});

test('D1 search stays inside the group; recall removes search and resend', async () => {
  const { db, sql } = openD1();
  const bucket = memoryBucket();
  const remote = new RemoteGroupFileStore(sql, bucket, () => new Date('2026-10-15T00:00:00Z'));
  try {
    const aBytes = Buffer.from('第一题：系统设计笔记');
    const bBytes = Buffer.from('另一群的系统设计笔记');
    const rowA = (await remote.record({ groupId: G, uploader: 7, messageId: '101', fileId: 'a', name: 'notes.md', size: aBytes.length }, 'pending')).row;
    await remote.store(rowA.id, aBytes);
    await remote.savePages(rowA.id, 'parsed', ['第一题：系统设计笔记']);
    const rowB = (await remote.record({ groupId: OTHER, uploader: 7, messageId: '201', fileId: 'b', name: 'other.md', size: bBytes.length }, 'pending')).row;
    await remote.store(rowB.id, bBytes);
    await remote.savePages(rowB.id, 'parsed', ['另一群的系统设计笔记']);

    const remoteHit = await remote.search(G, ['系统设计']);
    assert.equal(remoteHit.length, 1);
    assert.match(remoteHit[0].hit?.text ?? '', /系统设计/);
    assert.equal((await remote.search(OTHER, ['系统设计'])).length, 1);
    assert.equal((await remote.search(G, ['另一群'])).length, 0);
    assert.equal((await remote.search(G, ['笔记'])).length, 0, 'two-character terms match file names only, never the text (#965)');
    assert.equal((await remote.search(999, ['系统设计'])).length, 0);
    const remoteRow = (await remote.list(G))[0];
    assert.ok(await remote.bytesForResend(G, remoteRow.id));
    assert.equal(await remote.bytesForResend(OTHER, remoteRow.id), undefined);

    assert.equal(await remote.recall(G, '101'), 1);
    assert.equal((await remote.search(G, ['系统设计'])).length, 0);
    assert.equal(await remote.bytesForResend(G, remoteRow.id), undefined);
    assert.equal(bucket.objects.has(groupFileObjectKey(G, remoteRow.sha256!)!), false);
    assert.equal((await remote.search(OTHER, ['系统设计'])).length, 1, 'the other group stays searchable');
  } finally {
    db.close();
  }
});

test('R2 put skips the same checksum and does not overwrite a different one', async () => {
  const bucket = memoryBucket();
  const bytes = new Uint8Array(Buffer.from('same-bytes'));
  const sha = 'ab'.repeat(32);
  assert.equal(await bucket.putIfAbsent(G, sha, bytes), 'stored');
  assert.equal(await bucket.putIfAbsent(G, sha, bytes), 'exists');
  const key = groupFileObjectKey(G, sha)!;
  bucket.objects.set(key, { bytes: new Uint8Array([1, 2, 3]), sha: 'ff'.repeat(32) });
  await assert.rejects(bucket.putIfAbsent(G, sha, bytes), (e: any) => e instanceof GroupFileObjectError && e.code === 'checksum-mismatch');
  assert.equal(bucket.objects.get(key)?.sha, 'ff'.repeat(32));
});

test('group file statements use an index; the trigram plan is the FTS index (#331)', async () => {
  const { db, sql } = openD1();
  const plans = new Map<string, string[]>();
  const record = (text: string, values: SqlValue[]) => {
    if (plans.has(text)) return;
    plans.set(text, (db.prepare(`EXPLAIN QUERY PLAN ${text}`).all(...(values as any[])) as { detail: string }[]).map(r => r.detail));
  };
  type Recorded = SqlStatement & { inner: SqlStatement; text: string; values: SqlValue[] };
  const wrap = (inner: SqlStatement, text: string, values: SqlValue[] = []): Recorded => ({
    inner, text, values,
    bind: (...v: SqlValue[]) => wrap(inner.bind(...v), text, v),
    first: () => { record(text, values); return inner.first(); },
    all: () => { record(text, values); return inner.all(); },
    run: () => { record(text, values); return inner.run(); },
  }) as Recorded;
  const recorded: SqlDb = {
    prepare: text => wrap(sql.prepare(text), text),
    batch: statements => { for (const s of statements) record((s as Recorded).text, (s as Recorded).values); return sql.batch(statements.map(s => (s as Recorded).inner)); },
  };
  const bucket = memoryBucket();
  const body = Buffer.from('系统设计笔记');
  const store = new RemoteGroupFileStore(recorded, bucket, () => new Date('2026-10-15T00:00:00Z'));
  try {
    const row = (await store.record({ groupId: G, uploader: 7, messageId: '1', fileId: 'a', name: 'notes.md', size: body.length }, 'pending')).row;
    await store.store(row.id, body);
    await store.savePages(row.id, 'parsed', ['系统设计笔记']);
    await store.list(G);
    await store.search(G, ['系统设计']);
    await store.search(OTHER, ['系统设计']);
    // #965: file-name terms and the newest-files listing stay on the group's index, no scan.
    await store.search(G, ['笔记']);
    await store.search(G, ['notes', '笔记']);
    await store.search(G, ['系统设计', 'no']);
    await store.search(G, []);
    await store.search(G, [], 5, { uploader: 7, since: '2026-10-01' });
    await store.bytesForResend(G, row.id);
    await store.bytesForResend(OTHER, row.id);
    await store.recall(G, '1');
    const scans = [...plans.entries()].flatMap(([statement, steps]) => steps.filter(step => /^SCAN \w+/.test(step) && !step.includes('VIRTUAL TABLE INDEX')).map(step => ({ statement, step })));
    assert.deepEqual(scans, []);
    assert.ok([...plans.values()].some(steps => steps.some(step => step.includes('VIRTUAL TABLE INDEX'))), 'search ran on the trigram index');
  } finally { db.close(); }
});

test('groupFileDownloadErrorCode maps download errors to safe fixed codes', () => {
  assert.equal(groupFileDownloadErrorCode(new Error('Boom happened'), true), 'timeout');
  assert.equal(groupFileDownloadErrorCode(Object.assign(new Error('X y'), { name: 'AbortError' }), true), 'timeout');
  assert.equal(groupFileDownloadErrorCode(Object.assign(new Error('X y'), { code: 'busy' }), true), 'busy', 'a short code survives an abort that happened during retry backoff');
  assert.equal(groupFileDownloadErrorCode(Object.assign(new Error('HTTP 200 is not a failure'), { status: 200 })), 'download_failed');
  assert.equal(groupFileDownloadErrorCode(Object.assign(new Error('timed out talking to the host'), { code: 'ETIMEDOUT' })), 'timeout');
  assert.equal(groupFileDownloadErrorCode(new Error('missing_mapping')), 'missing_mapping');
  assert.equal(groupFileDownloadErrorCode(Object.assign(new Error('HTTP 502'), { status: 502 })), 'http_502');
  assert.equal(groupFileDownloadErrorCode(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })), 'network');
  assert.equal(groupFileDownloadErrorCode(Object.assign(new Error('https://evil.example/a?token=sekret'), { status: 403, data: { error: 'metadata_mismatch' } })), 'metadata_mismatch');
});
