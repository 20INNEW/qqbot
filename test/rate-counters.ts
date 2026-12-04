import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { nodeSql } from '../src/db/sql.js';
import {
  countDistinctSubjectsInWindow,
  getCounter,
  getCounterCount,
  getCountersBatch,
  getSubjectWindowSeries,
  incrementCounter,
  purgeExpiredCounters,
  purgeExpiredCountersStmt,
  purgeWindowBeforeStmt,
  sumNamespaceByWindow,
  takeCounter,
  takeCounterStmt,
} from '../src/db/rate-counters.js';

const MIGRATION_DIR = 'gateway/migrations';
const migrationFiles = () => fs.readdirSync(MIGRATION_DIR).filter(f => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();

function openPre0089(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const file of migrationFiles()) {
    if (file >= '0089_') break;
    db.exec(fs.readFileSync(path.join(MIGRATION_DIR, file), 'utf8'));
  }
  return db;
}

function openMigrated(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const file of migrationFiles()) {
    db.exec(fs.readFileSync(path.join(MIGRATION_DIR, file), 'utf8'));
  }
  return db;
}

function queryPlan(db: DatabaseSync, sql: string, ...params: (string | number | null)[]): string {
  return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[])
    .map(r => r.detail)
    .join('\n');
}

test('0089 backfills all 8 legacy rate-counter tables idempotently', async () => {
  const db = openPre0089();
  db.exec(`
    INSERT INTO users (id, email, created_at, status) VALUES ('u1', 'u1@example.com', '2026-11-20T00:00:00.000Z', 'active');
    INSERT INTO login_counters (day, scope, key, count) VALUES ('2026-11-22', 'email', 'h1', 3), ('2026-11-22', 'global', '-', 12);
    INSERT INTO guest_counters (day, scope, key, count) VALUES ('2026-11-22', 'ip', 'gip', 4), ('2026-11-22', 'global', '-', 55);
    INSERT INTO web_agent_usage (day, user_id, count) VALUES ('2026-11-22', 'u1', 7);
    INSERT INTO mcp_quota_daily (day, client, calls) VALUES ('2026-11-22', 'cli-1', 19);
    INSERT INTO mcp_quota_minute (minute, client, calls) VALUES (29400000, 'cli-1', 5);
    INSERT INTO link_digest_search_hits (minute, user_id, n) VALUES (29400000, 'u1', 2);
    INSERT INTO discussion_rate_limits (user_id, day, submissions, last_submission_id) VALUES ('u1', '2026-11-22', 4, 'post-abc');
    INSERT INTO member_profile_calls (group_id, day, calls) VALUES ('123456', '2026-11-22', 8);
  `);

  db.exec(fs.readFileSync(path.join(MIGRATION_DIR, '0089_unified_rate_counters.sql'), 'utf8'));
  const sql = nodeSql(db);

  assert.equal(await getCounterCount(sql, { namespace: 'login:email', subject: 'h1', window: '2026-11-22' }), 3);
  assert.equal(await getCounterCount(sql, { namespace: 'login:global', subject: '-', window: '2026-11-22' }), 12);
  assert.equal(await getCounterCount(sql, { namespace: 'web_guest:ip', subject: 'gip', window: '2026-11-22' }), 4);
  assert.equal(await getCounterCount(sql, { namespace: 'web_guest:global', subject: '-', window: '2026-11-22' }), 55);
  assert.equal(await getCounterCount(sql, { namespace: 'web_agent', subject: 'u1', window: '2026-11-22' }), 7);
  assert.equal(await getCounterCount(sql, { namespace: 'mcp_daily', subject: 'cli-1', window: '2026-11-22' }), 19);
  assert.equal(await getCounterCount(sql, { namespace: 'mcp_minute', subject: 'cli-1', window: '29400000' }), 5);
  assert.equal(await getCounterCount(sql, { namespace: 'link_digest_search', subject: 'u1', window: '29400000' }), 2);
  assert.equal(await getCounterCount(sql, { namespace: 'member_profile_calls', subject: '123456', window: '2026-11-22' }), 8);

  const discussion = await getCounter(sql, { namespace: 'discussion_daily', subject: 'u1', window: '2026-11-22' });
  assert.equal(discussion?.count, 4);
  assert.equal(discussion?.meta, 'post-abc');
  assert.ok((discussion?.expires_at ?? 0) > Date.parse('2026-11-22T00:00:00Z'));

  // Re-running backfill must not overwrite live counts.
  await incrementCounter(sql, { namespace: 'mcp_daily', subject: 'cli-1', window: '2026-11-22', expiresAt: 2_000_000_000_000 });
  const backfillOnly = fs.readFileSync(path.join(MIGRATION_DIR, '0089_unified_rate_counters.sql'), 'utf8')
    .replace(/CREATE\s+(?:TABLE|INDEX)[\s\S]*?;/gi, '');
  db.exec(backfillOnly);
  assert.equal(await getCounterCount(sql, { namespace: 'mcp_daily', subject: 'cli-1', window: '2026-11-22' }), 20);
  db.close();
});

test('takeCounter enforces strict caps and preserves meta on limit rejection', async () => {
  const db = openMigrated();
  const sql = nodeSql(db);

  // Zero limit must neither insert a row nor mutate anything.
  assert.equal(await takeCounter(sql, { namespace: 'web_agent', subject: 'u1', window: '2026-11-23', limit: 0, expiresAt: 100_000 }), null);
  assert.equal((await sql.batch([takeCounterStmt(sql, { namespace: 'web_agent', subject: 'u1', window: '2026-11-23', limit: 0, expiresAt: 100_000 })]))[0].changes, 0);
  assert.equal(await getCounter(sql, { namespace: 'web_agent', subject: 'u1', window: '2026-11-23' }), null);

  // Atomic increments with metadata CAS (discussion_daily pattern).
  const r1 = await takeCounter(sql, { namespace: 'discussion_daily', subject: 'u1', window: '2026-11-23', limit: 2, meta: 'sub-1', expiresAt: 100_000 });
  assert.equal(r1?.count, 1);
  assert.equal(r1?.meta, 'sub-1');

  const r2 = await takeCounter(sql, { namespace: 'discussion_daily', subject: 'u1', window: '2026-11-23', limit: 2, meta: 'sub-2', expiresAt: 200_000 });
  assert.equal(r2?.count, 2);
  assert.equal(r2?.meta, 'sub-2');
  assert.equal(r2?.expires_at, 200_000);

  // Over limit must reject and keep existing count and meta intact.
  const r3 = await takeCounter(sql, { namespace: 'discussion_daily', subject: 'u1', window: '2026-11-23', limit: 2, meta: 'sub-3', expiresAt: 300_000 });
  assert.equal(r3, null);
  const stored = await getCounter(sql, { namespace: 'discussion_daily', subject: 'u1', window: '2026-11-23' });
  assert.equal(stored?.count, 2);
  assert.equal(stored?.meta, 'sub-2');
  assert.equal(stored?.expires_at, 200_000);

  // Batch reads, window aggregations, and purging work across namespaces independently.
  await incrementCounter(sql, { namespace: 'web_agent', subject: 'u2', window: '2026-11-22', delta: 3, expiresAt: 50_000 });
  await incrementCounter(sql, { namespace: 'web_agent', subject: 'u3', window: '2026-11-23', delta: 4, expiresAt: 500_000 });
  const batch = await getCountersBatch(sql, [
    { namespace: 'discussion_daily', subject: 'u1', window: '2026-11-23' },
    { namespace: 'web_agent', subject: 'u2', window: '2026-11-22' },
    { namespace: 'web_agent', subject: 'missing', window: '2026-11-22' },
  ]);
  assert.equal(batch.size, 2);
  assert.deepEqual(await getSubjectWindowSeries(sql, 'web_agent', 'u2', '2026-11-20', '2026-11-25'), [{ window: '2026-11-22', count: 3 }]);
  assert.deepEqual(await sumNamespaceByWindow(sql, 'web_agent', '2026-11-22', '2026-11-23'), [
    { window: '2026-11-22', total: 3, subjects: 1 },
    { window: '2026-11-23', total: 4, subjects: 1 },
  ]);
  assert.equal(await countDistinctSubjectsInWindow(sql, 'web_agent', '2026-11-22', '2026-11-23'), 2);

  await sql.batch([purgeWindowBeforeStmt(sql, 'web_agent', '2026-11-23')]);
  assert.equal(await getCounterCount(sql, { namespace: 'web_agent', subject: 'u2', window: '2026-11-22' }), 0);
  assert.equal(await purgeExpiredCounters(sql, 250_000, 10), 1);
  assert.equal(await getCounter(sql, { namespace: 'discussion_daily', subject: 'u1', window: '2026-11-23' }), null);
  assert.equal(await getCounterCount(sql, { namespace: 'web_agent', subject: 'u3', window: '2026-11-23' }), 4);
  db.close();
});

test('permanent counters (expires_at = 0) are never purged by bounded or unbounded purgeExpiredCounters (#1771)', async () => {
  const db = openMigrated();
  const sql = nodeSql(db);

  await incrementCounter(sql, { namespace: 'skill_download', subject: '/.well-known/agent-skills/jiajia/SKILL.md', window: '2026-11-23', delta: 5, expiresAt: 0 });
  await incrementCounter(sql, { namespace: 'link_digest_views', subject: 'a'.repeat(24), window: '2026-11-23', delta: 9, expiresAt: 0 });
  await incrementCounter(sql, { namespace: 'link_digest_search', subject: 'u1', window: '29400000', delta: 1, expiresAt: 100_000 });
  await incrementCounter(sql, { namespace: 'link_digest_search', subject: 'u2', window: '29400001', delta: 1, expiresAt: 200_000 });
  await incrementCounter(sql, { namespace: 'link_digest_search', subject: 'u3', window: '29400002', delta: 1, expiresAt: 9_999_999_999_999 });

  // Bounded purge deletes only expired positive-TTL rows.
  assert.equal(await purgeExpiredCounters(sql, 150_000, 10), 1);
  assert.equal(await getCounterCount(sql, { namespace: 'link_digest_search', subject: 'u1', window: '29400000' }), 0);
  assert.equal(await getCounterCount(sql, { namespace: 'skill_download', subject: '/.well-known/agent-skills/jiajia/SKILL.md', window: '2026-11-23' }), 5);
  assert.equal(await getCounterCount(sql, { namespace: 'link_digest_views', subject: 'a'.repeat(24), window: '2026-11-23' }), 9);

  // Unbounded purge and statement purge also leave permanent (expires_at = 0) rows intact.
  assert.equal(await purgeExpiredCounters(sql, 500_000), 1);
  assert.equal(await getCounterCount(sql, { namespace: 'link_digest_search', subject: 'u2', window: '29400001' }), 0);
  await sql.batch([purgeExpiredCountersStmt(sql, 99_999_999_999_999)]);
  assert.equal(await getCounterCount(sql, { namespace: 'link_digest_search', subject: 'u3', window: '29400002' }), 0);
  assert.equal(await getCounterCount(sql, { namespace: 'skill_download', subject: '/.well-known/agent-skills/jiajia/SKILL.md', window: '2026-11-23' }), 5);
  assert.equal(await getCounterCount(sql, { namespace: 'link_digest_views', subject: 'a'.repeat(24), window: '2026-11-23' }), 9);

  // Subsequent increments on permanent counters preserve expires_at = 0.
  const updated = await incrementCounter(sql, { namespace: 'skill_download', subject: '/.well-known/agent-skills/jiajia/SKILL.md', window: '2026-11-23', delta: 2, expiresAt: 0 });
  assert.equal(updated.count, 7);
  assert.equal(updated.expires_at, 0);
  db.close();
});

test('rate_counters queries use PK or secondary indexes without scanning', () => {
  const db = openMigrated();
  const plans = [
    queryPlan(db, 'SELECT count FROM rate_counters WHERE namespace = ? AND subject = ? AND window = ?', 'mcp_daily', 'c1', '2026-11-23'),
    queryPlan(db, "SELECT COALESCE(SUM(count), 0) AS n FROM rate_counters WHERE namespace = 'web_guest:global' AND subject = '-' AND window >= ? AND window <= ?", '2026-11-01', '2026-11-23'),
    queryPlan(db, 'SELECT window, COALESCE(SUM(count), 0) AS total, COUNT(*) AS subjects FROM rate_counters WHERE namespace = ? AND window >= ? AND window <= ? GROUP BY window ORDER BY window', 'web_agent', '2026-11-01', '2026-11-23'),
    queryPlan(db, 'SELECT subject AS path, COALESCE(SUM(count), 0) AS count FROM rate_counters WHERE namespace = ? AND window >= ? AND window <= ? GROUP BY subject', 'skill_download', '2026-11-01', '2026-11-23'),
    queryPlan(db, 'SELECT COALESCE(SUM(count), 0) AS n FROM rate_counters WHERE namespace = ? AND window >= ? AND window <= ?', 'link_digest_views', '2026-11-01', '2026-11-23'),
    queryPlan(db, 'DELETE FROM rate_counters WHERE namespace = ? AND window < ?', 'login:email', '2026-11-20'),
    queryPlan(db, 'DELETE FROM rate_counters WHERE expires_at > 0 AND expires_at < ?', 1000),
  ];
  for (const plan of plans) {
    assert.doesNotMatch(plan, /\bSCAN\b/i, `unexpected scan:\n${plan}`);
    assert.match(plan, /\bSEARCH\b/i, `expected search:\n${plan}`);
  }
  db.close();
});
