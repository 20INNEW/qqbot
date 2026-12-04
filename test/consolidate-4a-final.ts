// #1775 Decision 4A Final (0101): drop qa_codes, model_settings_audit, dashboard_review_failures
// and safely rebuild dashboard_review_decisions preserving 100% existing decisions and failures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { nodeSql } from '../src/db/sql.js';
import { openMigratedDb } from './helpers/migrated-d1.js';
import { d1ReviewStore, SQL } from '../src/dashboard/cloud-projection.js';
import { REPORT_SQL } from '../src/dashboard/cloud-reports.js';
import { QUARANTINE_ADDED_SQL, QUARANTINE_NOW_SQL } from '../gateway/worker/admin-metrics-content.js';

const MIGRATION_DIR = 'gateway/migrations';
const MIGRATIONS = fs.readdirSync(MIGRATION_DIR).filter(f => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
const M0101 = '0101_drop_4a_and_rebuild_review_decisions.sql';

function openBefore0101(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of MIGRATIONS) {
    if (file === M0101) break;
    db.exec(fs.readFileSync(path.join(MIGRATION_DIR, file), 'utf8'));
  }
  return db;
}

const h = (ch: string) => ch.repeat(64);

test('0101 rebuild preserves 100% existing decisions and failures (decision-only, failure-only, and overlapping) and drops 3 legacy tables', () => {
  const db = openBefore0101();

  // Seed legacy tables to be dropped.
  db.prepare('INSERT INTO qa_codes(message_id, code) VALUES (?, ?)').run('a'.repeat(24), 'aaaaaaaa');
  db.prepare("INSERT INTO model_settings_audit(at, actor, before, after) VALUES ('2026-10-19T00:00:00.000Z', 'password', '{}', '{}')").run();

  // 1. Decision-only rows (accept, reject, uncertain).
  const insDec = db.prepare('INSERT INTO dashboard_review_decisions(hash, unit_id, policy, decision, reason, provider, model, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  insDec.run(h('1'), 'qa:1111', 'p1', 'accept', '高价值', 'deepseek-official', 'deepseek-flash', '2026-10-18T01:00:00.000Z');
  insDec.run(h('2'), 'standalone:2222', 'p1', 'reject', '闲聊', 'deepseek-official', 'deepseek-flash', '2026-10-18T02:00:00.000Z');
  insDec.run(h('3'), 'knowledge:3333', 'p1', 'uncertain', '需复核', 'deepseek-official', 'deepseek-flash', '2026-10-18T03:00:00.000Z');

  // 2. Failure-only rows (1 retrying, 1 quarantined).
  const insFail = db.prepare('INSERT INTO dashboard_review_failures(hash, unit_id, policy, invalid_attempts, last_failed_at, quarantined_at) VALUES (?, ?, ?, ?, ?, ?)');
  insFail.run(h('4'), 'qa:4444', 'p1', 2, '2026-10-19T01:00:00.000Z', null);
  insFail.run(h('5'), 'qa:5555', 'p1', 3, '2026-10-19T02:00:00.000Z', '2026-10-19T02:00:00.000Z');

  // 3. Overlapping hash present in BOTH tables.
  insDec.run(h('6'), 'qa:6666', 'p1', 'accept', '通过', 'deepseek-official', 'deepseek-flash', '2026-10-18T04:00:00.000Z');
  insFail.run(h('6'), 'qa:6666', 'p1', 1, '2026-10-19T03:00:00.000Z', null);

  // Apply 0101 migration.
  db.exec(fs.readFileSync(path.join(MIGRATION_DIR, M0101), 'utf8'));

  // Verify the 3 legacy tables are gone.
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(r => r.name));
  assert.equal(tables.has('qa_codes'), false);
  assert.equal(tables.has('model_settings_audit'), false);
  assert.equal(tables.has('dashboard_review_failures'), false);
  assert.equal(tables.has('dashboard_review_decisions'), true);

  // Verify 100% of rows and fields survived.
  const allRows = (db.prepare('SELECT * FROM dashboard_review_decisions ORDER BY hash').all() as Record<string, unknown>[]).map(r => ({ ...r }));
  assert.equal(allRows.length, 6);

  assert.deepEqual(allRows[0], {
    hash: h('1'), unit_id: 'qa:1111', policy: 'p1', decision: 'accept', reason: '高价值',
    provider: 'deepseek-official', model: 'deepseek-flash', at: '2026-10-18T01:00:00.000Z',
    invalid_attempts: 0, last_failed_at: null, quarantined_at: null,
  });
  assert.deepEqual(allRows[3], {
    hash: h('4'), unit_id: 'qa:4444', policy: 'p1', decision: null, reason: null,
    provider: null, model: null, at: null,
    invalid_attempts: 2, last_failed_at: '2026-10-19T01:00:00.000Z', quarantined_at: null,
  });
  assert.deepEqual(allRows[4], {
    hash: h('5'), unit_id: 'qa:5555', policy: 'p1', decision: null, reason: null,
    provider: null, model: null, at: null,
    invalid_attempts: 3, last_failed_at: '2026-10-19T02:00:00.000Z', quarantined_at: '2026-10-19T02:00:00.000Z',
  });
  assert.deepEqual(allRows[5], {
    hash: h('6'), unit_id: 'qa:6666', policy: 'p1', decision: 'accept', reason: '通过',
    provider: 'deepseek-official', model: 'deepseek-flash', at: '2026-10-18T04:00:00.000Z',
    invalid_attempts: 1, last_failed_at: '2026-10-19T03:00:00.000Z', quarantined_at: null,
  });
  db.close();
});

test('d1ReviewStore lifecycle on rebuilt dashboard_review_decisions: failures, quarantine, recovery without deleting decision, and failure-only clear', async () => {
  const db = openMigratedDb();
  const sql = nodeSql(db);
  const store = d1ReviewStore(sql);

  const fHash = h('a');
  const qHash = h('b');
  const state = await store.load();

  // Record a transient failure and a quarantined failure.
  await store.save(state, {
    decisions: [],
    failures: [
      { id: 'qa:aaaa', hash: fHash, policy: 'p1', invalidAttempts: 1, lastFailedAt: '2026-10-20T01:00:00.000Z' },
      { id: 'qa:bbbb', hash: qHash, policy: 'p1', invalidAttempts: 3, lastFailedAt: '2026-10-20T02:00:00.000Z', quarantinedAt: '2026-10-20T02:00:00.000Z' },
    ],
    clearedFailures: [],
  });

  // Failure-only rows load into state.failures, never state.decisions, and REPORT_SQL.decision ignores them.
  const loaded1 = await store.load();
  await store.loadUnits(loaded1, [fHash, qHash]);
  assert.deepEqual(loaded1.decisions, {});
  assert.equal(loaded1.failures?.[fHash]?.invalidAttempts, 1);
  assert.equal(loaded1.failures?.[qHash]?.quarantinedAt, '2026-10-20T02:00:00.000Z');
  assert.equal(await sql.prepare(REPORT_SQL.decision).bind(fHash).first(), null);
  assert.equal((await sql.prepare(QUARANTINE_NOW_SQL).first<{ n: number }>())?.n, 1);

  // Recovery: fHash succeeds with a decision AND is in clearedFailures -> decision MUST survive while failure columns clear!
  await store.save(state, {
    decisions: [{
      id: 'qa:aaaa', hash: fHash, policy: 'p1', decision: 'accept', reason: '有效问答',
      provider: 'deepseek-official', model: 'deepseek-flash', at: '2026-10-20T03:00:00.000Z',
    }],
    failures: [],
    clearedFailures: [fHash],
  });

  const loaded2 = await store.load();
  await store.loadUnits(loaded2, [fHash, qHash]);
  assert.equal(loaded2.decisions[fHash]?.decision, 'accept', 'clearedFailures must not delete newly saved decision');
  assert.equal(loaded2.failures?.[fHash], undefined, 'failure fields are cleared on decision');
  assert.equal((await sql.prepare(REPORT_SQL.decision).bind(fHash).first<{ decision: string }>())?.decision, 'accept');

  // Clearing a failure-only row (qHash) without a decision deletes the row cleanly.
  await store.save(state, { decisions: [], failures: [], clearedFailures: [qHash] });
  assert.equal(db.prepare('SELECT * FROM dashboard_review_decisions WHERE hash = ?').get(qHash), undefined);
  assert.equal((await sql.prepare(QUARANTINE_NOW_SQL).first<{ n: number }>())?.n, 0);
  db.close();
});

test('EXPLAIN QUERY PLAN: rebuilt dashboard_review_decisions queries use PK and partial quarantine index', () => {
  const db = openMigratedDb();
  const plan = (query: string, ...args: (string | number)[]) =>
    (db.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...args) as { detail: string }[]).map(r => r.detail).join('\n');

  const cases: [string, string, (string | number)[], RegExp][] = [
    ['loadUnits PK', SQL.decisions(2), [h('1'), h('2')], /SEARCH dashboard_review_decisions USING INDEX sqlite_autoindex_dashboard_review_decisions_1/],
    ['clearFailureDecision PK', SQL.clearFailureDecision, [h('1')], /SEARCH dashboard_review_decisions USING INDEX sqlite_autoindex_dashboard_review_decisions_1/],
    ['clearFailureRow PK', SQL.clearFailureRow, [h('1')], /SEARCH dashboard_review_decisions USING INDEX sqlite_autoindex_dashboard_review_decisions_1/],
    ['report decision PK', REPORT_SQL.decision, [h('1')], /SEARCH dashboard_review_decisions USING INDEX sqlite_autoindex_dashboard_review_decisions_1/],
    ['quarantine now partial index', QUARANTINE_NOW_SQL, [], /USING COVERING INDEX dashboard_review_decisions_quarantine/],
    ['quarantine period partial index', QUARANTINE_ADDED_SQL, ['2026-10-01', '2026-10-08'], /SEARCH dashboard_review_decisions USING COVERING INDEX dashboard_review_decisions_quarantine/],
  ];

  for (const [label, query, args, expected] of cases) {
    const detail = plan(query, ...args);
    assert.match(detail, expected, `${label}\nSQL: ${query}\nPLAN:\n${detail}`);
  }
  db.close();
});
