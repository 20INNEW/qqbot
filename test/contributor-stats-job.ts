import assert from 'node:assert/strict';
import test from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { d1Sql, type SqlDb, type SqlStatement, type SqlValue } from '../src/db/sql.js';
import { acquireLease } from '../src/db/job-leases.js';
import { pseudonymHashAsync } from '../src/dashboard/message-rules.js';
import { CONTRIBUTOR_STATS_LEASE, runCloudContributorStats } from '../src/contributors/cloud-stats.js';
import { DEFAULT_THRESHOLDS } from '../src/contributors/levels.js';
import { CONTRIBUTOR_STATS_CRON, contributorStatsOn, runContributorStatsJob } from '../src/group-agent/contributor-stats-job.js';
import groupWorker from '../src/group-agent/worker.js';
import { fakeD1 } from './fake-d1.js';
import { openMigratedDb } from './helpers/migrated-d1.js';

const SECRET = 'synthetic-pseudonym-secret-1775';
const hex = (n: number) => n.toString(16).padStart(24, '0');
const T_EARLY = '2025-01-10T00:00:00.000Z';
const T_MID = '2026-08-01T00:00:00.000Z';
const T_NOW = new Date('2026-11-26T04:00:00.000Z'); // 12:00 Asia/Shanghai on 2026-11-26

type Plan = { sql: string; steps: string[] };
type Recorded = SqlStatement & { inner: SqlStatement; text: string; values: SqlValue[] };

function recorder(sql: SqlDb, db: DatabaseSync, plans: Map<string, Plan>): SqlDb {
  const record = (s: Recorded) => {
    if (plans.has(s.text)) return;
    plans.set(s.text, {
      sql: s.text,
      steps: (db.prepare(`EXPLAIN QUERY PLAN ${s.text}`).all(...s.values) as { detail: string }[]).map(r => r.detail),
    });
  };
  const wrap = (inner: SqlStatement, text: string, values: SqlValue[] = []): Recorded => {
    const s: Recorded = {
      inner,
      text,
      values,
      bind: (...v) => wrap(inner.bind(...v), text, v),
      first: () => { record(s); return inner.first(); },
      all: () => { record(s); return inner.all(); },
      run: () => { record(s); return inner.run(); },
    } as Recorded;
    return s;
  };
  return {
    prepare: text => wrap(sql.prepare(text), text),
    batch: statements => {
      for (const s of statements) record(s as Recorded);
      return sql.batch(statements.map(s => (s as Recorded).inner));
    },
  };
}

function seedEntry(db: DatabaseSync, id: string, status: 'published' | 'draft' | 'hidden', sourceIds: string[]) {
  db.prepare(`INSERT INTO entries (id, title, conclusion, points, type, as_of, may_expire, status, featured, created_at, updated_at)
    VALUES (?, '测试条目', '测试结论', '["要点"]', 'method', '2026-10-01', 0, ?, 1, ?, ?)`).run(id, status, T_MID, T_MID);
  for (const sid of sourceIds) {
    db.prepare('INSERT INTO entry_sources (entry_id, source_id) VALUES (?, ?)').run(id, sid);
  }
}

async function seedFixture(db: DatabaseSync) {
  // 群友1: early joiner (22 months before 2026-11-26 -> capped at 12 pts) + 1 published Q&A entry (10 pts) + 1 published interview (10 pts) => 32 pts (rank 2)
  db.prepare("INSERT INTO dashboard_messages (id, t, role, speaker, text, group_id) VALUES (?, ?, 'user', '群友1', '最早发言', 10001)").run(hex(101), T_EARLY);
  db.prepare("INSERT INTO dashboard_messages (id, t, role, speaker, text, group_id) VALUES (?, ?, 'user', '群友2', '中期发言', 10001)").run(hex(102), T_MID);

  // Q&A turn for 群友1 + context message by 群友2
  db.prepare("INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?, ?, 'user', '群友2', '前置上下文问题')").run(hex(1), T_MID);
  db.prepare("INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?, ?, 'user', '群友1', '核心提问')").run(hex(2), T_MID);
  db.prepare("INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?, ?, 'bot', 'bot', '详细回答')").run(hex(3), T_MID);
  db.prepare("INSERT INTO public_turns (question_id, answer_id, linked_by, context_ids) VALUES (?, ?, 'recorded', ?)").run(hex(2), hex(3), JSON.stringify([hex(1)]));

  // Standalone public message for 群友3
  db.prepare("INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?, ?, 'user', '群友3', '独立干货分享')").run(hex(4), T_MID);

  // Published entry e1 cites Q&A hex(2) -> contributors: 群友1 and 群友2
  seedEntry(db, 'entry-1', 'published', [hex(2)]);
  // Published entry e2 cites standalone hex(4) -> contributor: 群友3
  seedEntry(db, 'entry-2', 'published', [hex(4)]);
  // Published entry e3 cites a non-public source hex(99) -> invisible, must NOT award points
  seedEntry(db, 'entry-hidden-src', 'published', [hex(2), hex(99)]);
  // Draft entry e4 -> must NOT award points
  seedEntry(db, 'entry-draft', 'draft', [hex(2)]);

  // Published interview owned by synthetic QQ 900001 -> mapped to 群友1 via dashboard_pseudonyms
  const hash1 = await pseudonymHashAsync(SECRET, 900001);
  db.prepare('INSERT INTO dashboard_pseudonyms (hash, seq) VALUES (?, 1)').run(hash1);
  db.prepare(`INSERT INTO interview_submissions (id, request, scope, owner, raw, state, reason, created, public)
    VALUES ('int-1', 'req-1', 'group:10001:user:900001', 900001, '面经原稿', 'published', 'ok', 1700000000000, '{}')`).run();
  // Hidden interview -> must NOT award points
  db.prepare(`INSERT INTO interview_submissions (id, request, scope, owner, raw, state, reason, created, public)
    VALUES ('int-2', 'req-2', 'group:10001:user:900001', 900001, '未公开原稿', 'hidden', 'hold', 1700000000001, NULL)`).run();
}

test('#1775: initial cloud run computes contributor_stats + thresholds without marking first backfill as ranked up, and re-run is idempotent', async () => {
  const db = openMigratedDb();
  await seedFixture(db);
  const sql = d1Sql(fakeD1(db));

  const first = await runCloudContributorStats({ sql, pseudonymSecret: SECRET, now: T_NOW });
  assert.deepEqual(first, { status: 'ok', members: 3, written: 3, rankedUp: 0, thresholdsWritten: true });

  const rows = db.prepare('SELECT label, rank, months, ranked_up_on, score, answer, useful, correction, interview FROM contributor_stats ORDER BY label').all() as Record<string, unknown>[];
  assert.deepEqual(rows.map(r => ({ ...r })), [
    // 群友1: 22 months (12 pts cap) + 1 answer (10) + 1 interview (10) = 32 -> rank 2, no ranked_up_on on firstRun
    { label: '群友1', rank: 2, months: 22, ranked_up_on: null, score: 32, answer: 1, useful: 0, correction: 0, interview: 1 },
    // 群友2: 3 months (3 pts) + 1 answer via context (10) = 13 -> rank 1
    { label: '群友2', rank: 1, months: 3, ranked_up_on: null, score: 13, answer: 1, useful: 0, correction: 0, interview: 0 },
    // 群友3: 3 months (3 pts) + 1 answer via standalone (10) = 13 -> rank 1
    { label: '群友3', rank: 1, months: 3, ranked_up_on: null, score: 13, answer: 1, useful: 0, correction: 0, interview: 0 },
  ]);

  const thresholdsRow = db.prepare("SELECT value FROM kv_state WHERE namespace = 'contributors' AND key = 'thresholds'").get() as { value: string };
  assert.deepEqual(JSON.parse(thresholdsRow.value), [...DEFAULT_THRESHOLDS]);

  // Second run with nothing changed writes zero stat rows and zero threshold rows.
  const second = await runCloudContributorStats({ sql, pseudonymSecret: SECRET, now: T_NOW });
  assert.deepEqual(second, { status: 'ok', members: 3, written: 0, rankedUp: 0, thresholdsWritten: false });

  db.close();
});

test('#1775: subsequent runs record ranked_up_on, keep ranks monotonic on withdrawal, and preserve historical QQ months', async () => {
  const db = openMigratedDb();
  await seedFixture(db);
  const sql = d1Sql(fakeD1(db));

  // Pre-seed a historical row with 30 months (from pre-#1749 QQ join_time) and rank 2.
  db.prepare(`INSERT INTO contributor_stats (label, rank, months, ranked_up_on, score, answer, useful, correction, interview, updated_at)
    VALUES ('群友2', 1, 3, NULL, 13, 1, 0, 0, 0, '2026-11-25T00:00:00.000Z'),
           ('群友9', 2, 30, NULL, 22, 1, 0, 0, 0, '2026-11-25T00:00:00.000Z')`).run();

  // Add a second published entry for 群友2 -> 3 months + 2 answers (20) = 23 >= 15 -> ranks up from 1 to 2!
  seedEntry(db, 'entry-new', 'published', [hex(1)]);

  const up = await runCloudContributorStats({ sql, pseudonymSecret: SECRET, now: T_NOW });
  assert.equal(up.status, 'ok');
  assert.equal(up.rankedUp, 2); // 群友1 (new -> rank 2) and 群友2 (1 -> 2)

  const m2 = db.prepare("SELECT rank, months, ranked_up_on, score, answer FROM contributor_stats WHERE label = '群友2'").get() as Record<string, unknown>;
  assert.deepEqual({ ...m2 }, { rank: 2, months: 3, ranked_up_on: '2026-11-26', score: 23, answer: 2 });

  // 群友9 has no entries left (answer withdrawn), so score drops to 12 (months cap), but rank stays 2 and months stays 30!
  const m9 = db.prepare("SELECT rank, months, ranked_up_on, score, answer FROM contributor_stats WHERE label = '群友9'").get() as Record<string, unknown>;
  assert.deepEqual({ ...m9 }, { rank: 2, months: 30, ranked_up_on: null, score: 12, answer: 0 });

  // Now withdraw entry-new and entry-1: 群友2's score drops to 3, but rank stays 2 and ranked_up_on stays '2026-11-26'.
  db.prepare("UPDATE entries SET status = 'hidden' WHERE id IN ('entry-new', 'entry-1')").run();
  const afterWithdraw = await runCloudContributorStats({ sql, pseudonymSecret: SECRET, now: T_NOW });
  assert.equal(afterWithdraw.status, 'ok');
  assert.equal(afterWithdraw.rankedUp, 0);
  const m2After = db.prepare("SELECT rank, months, ranked_up_on, score, answer FROM contributor_stats WHERE label = '群友2'").get() as Record<string, unknown>;
  assert.deepEqual({ ...m2After }, { rank: 2, months: 3, ranked_up_on: '2026-11-26', score: 3, answer: 0 });

  db.close();
});

test('#1775: overlapping run respects job_leases and returns locked without writes', async () => {
  const db = openMigratedDb();
  await seedFixture(db);
  const sql = d1Sql(fakeD1(db));

  const held = await acquireLease(sql, { jobName: CONTRIBUTOR_STATS_LEASE, owner: 'other-worker', ttlMs: 60_000, nowMs: T_NOW.getTime() });
  assert.ok(held);

  const res = await runCloudContributorStats({ sql, pseudonymSecret: SECRET, now: T_NOW, owner: 'this-worker' });
  assert.deepEqual(res, { status: 'locked', members: 0, written: 0, rankedUp: 0, thresholdsWritten: false });
  assert.equal((db.prepare('SELECT count(*) AS n FROM contributor_stats').get() as { n: number }).n, 0);

  db.close();
});

test('#1775: group Worker Cron wiring runs by default, honors CONTRIBUTOR_STATS=off, and logs counts only', async () => {
  assert.equal(contributorStatsOn({}), true);
  assert.equal(contributorStatsOn({ CONTRIBUTOR_STATS: 'on' }), true);
  assert.equal(contributorStatsOn({ CONTRIBUTOR_STATS: 'off' }), false);
  assert.equal(contributorStatsOn({ CONTRIBUTOR_STATS: '0' }), false);

  const db = openMigratedDb();
  await seedFixture(db);
  const d1 = fakeD1(db);
  const logs: { event: string; data: Record<string, unknown> }[] = [];
  const log = (event: string, data: Record<string, unknown>) => logs.push({ event, data });

  // Disabled via rollback switch
  assert.equal(await runContributorStatsJob({ DB: d1, DASHBOARD_PSEUDONYM_SECRET: SECRET, CONTRIBUTOR_STATS: 'off' }, log, T_NOW), undefined);
  assert.equal(logs.length, 0);

  // Missing DB logs unavailable and does not throw
  assert.equal(await runContributorStatsJob({}, log, T_NOW), undefined);
  assert.deepEqual(logs, [{ event: 'contributor_stats_unavailable', data: { db: false } }]);

  // Wired through worker.scheduled on CONTRIBUTOR_STATS_CRON
  const pending: Promise<unknown>[] = [];
  await groupWorker.scheduled(
    { cron: CONTRIBUTOR_STATS_CRON },
    { DB: d1, DASHBOARD_PSEUDONYM_SECRET: SECRET } as never,
    { waitUntil(p) { pending.push(p); } },
  );
  await Promise.all(pending);
  assert.equal((db.prepare('SELECT count(*) AS n FROM contributor_stats').get() as { n: number }).n, 3);

  // Direct job run logs only numeric/status fields (never QQ IDs or labels)
  logs.length = 0;
  await runContributorStatsJob({ DB: d1, DASHBOARD_PSEUDONYM_SECRET: SECRET }, log, T_NOW);
  assert.equal(logs.length, 1);
  assert.equal(logs[0]!.event, 'contributor_stats');
  const serialized = JSON.stringify(logs);
  assert.equal(serialized.includes('900001'), false);
  assert.equal(serialized.includes('群友'), false);

  db.close();
});

test('#1775: every D1 statement executed by runCloudContributorStats uses an index (zero full table scans)', async () => {
  const db = openMigratedDb();
  await seedFixture(db);
  const plans = new Map<string, Plan>();
  const sql = recorder(d1Sql(fakeD1(db)), db, plans);

  // Run initial backfill and incremental pass so every read/write query plan is recorded.
  const first = await runCloudContributorStats({ sql, pseudonymSecret: SECRET, now: T_NOW });
  assert.equal(first.status, 'ok');
  db.prepare("INSERT INTO dashboard_messages (id, t, role, speaker, text, group_id) VALUES (?, '2026-11-26T01:00:00.000Z', 'user', '群友4', '新消息', 10001)").run(hex(104));
  const second = await runCloudContributorStats({ sql, pseudonymSecret: SECRET, now: T_NOW });
  assert.equal(second.status, 'ok');

  const scans = [...plans.values()].flatMap(p =>
    p.steps
      .filter(s => /^SCAN /.test(s) && !/^SCAN CONSTANT ROW/.test(s))
      .map(s => ({ sql: p.sql, step: s })),
  );
  assert.deepEqual(scans, [], `Unexpected full table scans: ${JSON.stringify(scans, null, 2)}`);
  assert.ok(plans.size >= 8, `Expected recorded query plans, got ${plans.size}`);

  db.close();
});
