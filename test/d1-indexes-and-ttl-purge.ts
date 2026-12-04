import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { d1Sql, type SqlDb, type SqlStatement, type SqlValue } from '../src/db/sql.js';
import { fakeD1 } from './fake-d1.js';
import { openMigratedDb } from './helpers/migrated-d1.js';
import { readRecurrence, recurrenceTopics } from '../src/knowledge-gap/recurrence.js';
import { LinkDigestStore } from '../src/link-digest/store.js';
import { applyDreamRun } from '../src/dream/store.js';
import {
  CONVERSATION_CLAIMS_PURGE_LIMIT,
  CONVERSATION_CLAIMS_RETENTION_DAYS,
  purgeExpiredConversationClaims,
} from '../src/group-agent/session-store.js';
import groupWorker from '../src/group-agent/worker.js';
import { SEAL_CRON } from '../src/group-agent/seal-days.js';

const { purgeOAuth } = await import('../gateway/worker/mcp-oauth.js');
const {
  TTL_PURGE_LIMIT,
  purgeExpiredD1,
  purgeExpiredGithubRepoCache,
  purgeExpiredSessions,
} = await import('../gateway/worker/ttl-purge.js');
const gatewayWorker = (await import('../gateway/worker/index.js')).default;

const BEFORE_0094 = '0093_drop_consolidated_legacy_tables.sql';

const EXPECTED_9_UNINDEXED_FKS = [
  'discussion_posts(parent_id)',
  'distill_sources(entry_id)',
  'entry_related(related_id)',
  'entry_revisions(entry_id)',
  'link_digest_views(key)',
  'mcp_oauth_codes(grant_id)',
  'mcp_oauth_grants(client_id)',
  'topic_labels(sub_id)',
  'topic_labels(topic_id)',
];

/** Audits every REFERENCES foreign key across the whole D1 schema using PRAGMA foreign_key_list / index_list. */
function findUnindexedForeignKeys(db: DatabaseSync): string[] {
  const tables = (
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]
  ).map((r) => r.name);

  const unindexed: string[] = [];
  for (const table of tables) {
    const fks = db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as {
      id: number;
      seq: number;
      table: string;
      from: string;
      to: string;
    }[];
    if (!fks.length) continue;

    const byId = new Map<number, typeof fks>();
    for (const fk of fks) {
      const list = byId.get(fk.id) ?? [];
      list.push(fk);
      byId.set(fk.id, list);
    }

    const tableInfo = db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string; pk: number }[];
    const pkCols = tableInfo.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    const idxList = db.prepare(`PRAGMA index_list("${table}")`).all() as { name: string; partial: number }[];

    const indexes: { cols: string[]; partial: number; whereSql: string | null }[] = [];
    if (pkCols.length) indexes.push({ cols: pkCols, partial: 0, whereSql: null });
    for (const idx of idxList) {
      const cols = (db.prepare(`PRAGMA index_info("${idx.name}")`).all() as { seqno: number; name: string }[])
        .sort((a, b) => a.seqno - b.seqno)
        .map((c) => c.name);
      const master = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?").get(idx.name) as { sql: string | null } | undefined;
      indexes.push({ cols, partial: idx.partial, whereSql: master?.sql ?? null });
    }

    for (const fkRows of byId.values()) {
      fkRows.sort((a, b) => a.seq - b.seq);
      const fkCols = fkRows.map((r) => r.from);
      const covered = indexes.some((idx) => {
        if (fkCols.length > idx.cols.length) return false;
        if (!fkCols.every((col, i) => idx.cols[i] === col)) return false;
        if (!idx.partial) return true;
        if (fkCols.length === 1 && idx.whereSql) {
          const escaped = fkCols[0]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return new RegExp(`\\bWHERE\\s+(?:"${escaped}"|\`${escaped}\`|\\[${escaped}\\]|${escaped})\\s+IS\\s+NOT\\s+NULL\\s*$`, 'i').test(idx.whereSql.trim());
        }
        return false;
      });
      if (!covered) unindexed.push(`${table}(${fkCols.join(', ')})`);
    }
  }
  return unindexed.sort();
}

function planDetails(db: DatabaseSync, sql: string, params: SqlValue[] = []): string[] {
  return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map((r) => r.detail);
}

type RecordedPlan = { sql: string; steps: string[] };
type RecordedStmt = SqlStatement & { inner: SqlStatement; text: string; values: SqlValue[] };

function recordSqlPlans(sql: SqlDb, db: DatabaseSync, plans: RecordedPlan[]): SqlDb {
  const capture = (s: RecordedStmt) => {
    plans.push({ sql: s.text, steps: planDetails(db, s.text, s.values) });
  };
  const wrap = (inner: SqlStatement, text: string, values: SqlValue[] = []): RecordedStmt => {
    const stmt: RecordedStmt = {
      inner,
      text,
      values,
      bind: (...v) => wrap(inner.bind(...v), text, v),
      first: () => { capture(stmt); return inner.first(); },
      all: () => { capture(stmt); return inner.all(); },
      run: () => { capture(stmt); return inner.run(); },
    } as RecordedStmt;
    return stmt;
  };
  return {
    prepare: (text) => wrap(sql.prepare(text), text),
    batch: (stmts) => {
      for (const s of stmts) capture(s as RecordedStmt);
      return sql.batch(stmts.map((s) => (s as RecordedStmt).inner));
    },
  };
}

function recordD1Plans(db: DatabaseSync, plans: RecordedPlan[]) {
  const inner = fakeD1(db);
  const capture = (text: string, values: SqlValue[]) => {
    plans.push({ sql: text, steps: planDetails(db, text, values) });
  };
  const wrap = (stmt: any, text: string, values: SqlValue[] = []): any => ({
    __inner: stmt,
    __text: text,
    __values: values,
    bind(...v: SqlValue[]) { return wrap(stmt.bind(...v), text, v); },
    first() { capture(text, values); return stmt.first(); },
    all() { capture(text, values); return stmt.all(); },
    run() { capture(text, values); return stmt.run(); },
  });
  return {
    prepare(text: string) { return wrap(inner.prepare(text), text); },
    batch(stmts: any[]) {
      for (const s of stmts) capture(s.__text, s.__values);
      return inner.batch(stmts.map((s) => s.__inner));
    },
  };
}

test('#1769: PRAGMA foreign_key_list has 9 unindexed FKs before 0094 and 0 after 0094', () => {
  const before = openMigratedDb({ upto: BEFORE_0094 });
  try {
    assert.deepEqual(findUnindexedForeignKeys(before), EXPECTED_9_UNINDEXED_FKS);
  } finally {
    before.close();
  }

  const after = openMigratedDb();
  try {
    assert.deepEqual(findUnindexedForeignKeys(after), []);
  } finally {
    after.close();
  }
});

test('#1769: EXPLAIN QUERY PLAN shifts from SCAN before 0094 to SEARCH ... USING INDEX after 0094 across all 9 paths', async () => {
  const nowMs = Date.parse('2026-11-26T00:00:00.000Z');
  const nowIso = new Date(nowMs).toISOString();
  const nowSec = Math.floor(nowMs / 1000);

  // 1) Before 0094: verify each path suffered from a full SCAN (or unindexed expires_at scan on dream_takes).
  const before = openMigratedDb({ upto: BEFORE_0094 });
  try {
    const beforeCases: [string, string, SqlValue[], RegExp][] = [
      [
        'purgeOAuth codes',
        'DELETE FROM mcp_oauth_codes WHERE rowid IN (SELECT rowid FROM mcp_oauth_codes WHERE expires_at < ? LIMIT 500)',
        [nowSec],
        /\bSCAN mcp_oauth_codes\b/,
      ],
      [
        'purgeOAuth idle clients (N x M)',
        'DELETE FROM mcp_oauth_clients WHERE client_id IN (SELECT client_id FROM mcp_oauth_clients c WHERE created_at < ? AND NOT EXISTS (SELECT 1 FROM mcp_oauth_grants g WHERE g.client_id = c.client_id) LIMIT 500)',
        [nowSec - 86_400],
        /\bSCAN c\b/,
      ],
      [
        'recurrence filled',
        "SELECT week, topic, status_at FROM knowledge_gap_status WHERE status = 'filled' AND status_at IS NOT NULL ORDER BY status_at DESC LIMIT ?",
        [500],
        /\bSCAN knowledge_gap_status\b/,
      ],
      [
        'public-orphans dashboard_knowledge_sources select',
        "SELECT DISTINCT item_id AS a, NULL AS b FROM dashboard_knowledge_sources WHERE item_id IN ('k1', 'k2')",
        [],
        /\bSCAN dashboard_knowledge_sources\b/,
      ],
      [
        'public-orphans dashboard_knowledge_sources delete',
        "DELETE FROM dashboard_knowledge_sources WHERE item_id IN ('k1', 'k2')",
        [],
        /\bSCAN dashboard_knowledge_sources\b/,
      ],
      [
        'link-digest groupsForReader',
        "SELECT d.group_id AS group_id FROM (SELECT group_id, MAX(fetched_at) AS at FROM link_digests WHERE expires_at > ? GROUP BY +group_id) d WHERE EXISTS (SELECT 1 FROM group_messages m WHERE m.group_id = CAST(d.group_id AS INTEGER) AND m.user_id = ? AND m.role = 'user') ORDER BY d.at DESC LIMIT ?",
        [nowMs, 12345, 20],
        /\bSCAN link_digests\b/,
      ],
      [
        'user_sessions TTL purge',
        'DELETE FROM user_sessions WHERE rowid IN (SELECT rowid FROM user_sessions WHERE expires_at <= ? LIMIT 500)',
        [nowIso],
        /\bSCAN user_sessions\b/,
      ],
      [
        'conversation_claims TTL purge',
        'DELETE FROM conversation_claims WHERE rowid IN (SELECT rowid FROM conversation_claims WHERE time < ? LIMIT 500)',
        [nowIso],
        /\bSCAN conversation_claims\b/,
      ],
      [
        'github_repo_cache TTL purge',
        'DELETE FROM github_repo_cache WHERE rowid IN (SELECT rowid FROM github_repo_cache WHERE expires_at <= ? LIMIT 500)',
        [nowMs],
        /\bSCAN github_repo_cache\b/,
      ],
    ];

    for (const [label, sql, params, expectedScan] of beforeCases) {
      const joined = planDetails(before, sql, params).join(' | ');
      assert.match(joined, expectedScan, `before 0094 expected SCAN for ${label}, got: ${joined}`);
    }

    const beforeDream = planDetails(
      before,
      "UPDATE dream_takes SET status = 'expired', updated_at = ? WHERE status = 'active' AND locked = 0 AND expires_at IS NOT NULL AND expires_at <= ?",
      [nowIso, nowIso],
    ).join(' | ');
    assert.doesNotMatch(beforeDream, /dream_takes_status_expires/, `before 0094 dream_takes should not have expires index: ${beforeDream}`);
  } finally {
    before.close();
  }

  // 2) After 0094: run the real code paths through EXPLAIN QUERY PLAN recorders.
  const after = openMigratedDb();
  try {
    const d1Plans: RecordedPlan[] = [];
    const env = { DB: recordD1Plans(after, d1Plans) };
    await purgeOAuth(env, nowMs);
    await purgeExpiredD1(env, nowMs);

    const findPlan = (plans: RecordedPlan[], snippet: string) => {
      const found = plans.find((p) => p.sql.includes(snippet));
      assert.ok(found, `expected recorded statement containing: ${snippet}`);
      return found.steps.join(' | ');
    };

    const oauthCodesPlan = findPlan(d1Plans, 'FROM mcp_oauth_codes WHERE expires_at');
    assert.match(oauthCodesPlan, /SEARCH mcp_oauth_codes USING (COVERING )?INDEX mcp_oauth_codes_expiry/);
    assert.doesNotMatch(oauthCodesPlan, /\bSCAN mcp_oauth_codes\b/);

    const oauthClientsPlan = findPlan(d1Plans, 'FROM mcp_oauth_clients c WHERE created_at');
    assert.match(oauthClientsPlan, /SEARCH c USING (COVERING )?INDEX mcp_oauth_clients_created/);
    assert.match(oauthClientsPlan, /SEARCH g USING (COVERING )?INDEX mcp_oauth_grants_client/);
    assert.doesNotMatch(oauthClientsPlan, /\bSCAN (c|g|mcp_oauth_clients|mcp_oauth_grants)\b/);

    const sessionsPlan = findPlan(d1Plans, 'FROM user_sessions WHERE expires_at');
    assert.match(sessionsPlan, /SEARCH user_sessions USING (COVERING )?INDEX user_sessions_expires/);
    assert.doesNotMatch(sessionsPlan, /\bSCAN user_sessions\b/);

    const repoCachePlan = findPlan(d1Plans, 'FROM github_repo_cache WHERE expires_at');
    assert.match(repoCachePlan, /SEARCH github_repo_cache USING (COVERING )?INDEX github_repo_cache_expires/);
    assert.doesNotMatch(repoCachePlan, /\bSCAN github_repo_cache\b/);

    const sqlPlans: RecordedPlan[] = [];
    const sql = recordSqlPlans(d1Sql(fakeD1(after)), after, sqlPlans);

    await readRecurrence(sql, new Date(nowMs));
    await recurrenceTopics(sql);
    await new LinkDigestStore(sql, () => nowMs).groupsForReader(12345, 20);
    // The expired-takes sweep runs inside every Dreaming apply batch.
    await applyDreamRun(sql, { kind: 'manual', day: '2026-11-25', episodes: 0, inputChars: 0, model: 'test', takes: [], consolidatedCorrectionIds: [], summary: '', now: nowMs });
    await purgeExpiredConversationClaims(sql, nowMs);

    const recPlan = findPlan(sqlPlans, "FROM knowledge_gap_status WHERE status = 'filled' AND status_at");
    assert.match(recPlan, /SEARCH knowledge_gap_status USING (COVERING )?INDEX knowledge_gap_status_status_at/);
    assert.doesNotMatch(recPlan, /\bSCAN knowledge_gap_status\b/);

    const recTopicsPlan = findPlan(sqlPlans, "SELECT topic FROM knowledge_gap_status WHERE status = 'filled'");
    assert.match(recTopicsPlan, /SEARCH knowledge_gap_status USING (COVERING )?INDEX knowledge_gap_status_status_at/);
    assert.doesNotMatch(recTopicsPlan, /\bSCAN knowledge_gap_status\b/);

    const linkPlan = findPlan(sqlPlans, 'FROM link_digests WHERE expires_at > ?');
    assert.match(linkPlan, /SEARCH link_digests USING (COVERING )?INDEX link_digests_expires/);
    assert.doesNotMatch(linkPlan, /\bSCAN link_digests\b/);

    const dreamPlan = findPlan(sqlPlans, "UPDATE dream_takes SET status = 'expired'");
    assert.match(dreamPlan, /SEARCH dream_takes USING (COVERING )?INDEX dream_takes_status_expires/);
    assert.doesNotMatch(dreamPlan, /\bSCAN dream_takes\b/);

    const claimsPlan = findPlan(sqlPlans, 'FROM conversation_claims WHERE time < ?');
    assert.match(claimsPlan, /SEARCH conversation_claims USING (COVERING )?INDEX conversation_claims_time/);
    assert.doesNotMatch(claimsPlan, /\bSCAN conversation_claims\b/);

    const dksSelectPlan = planDetails(
      after,
      "SELECT DISTINCT item_id AS a, NULL AS b FROM dashboard_knowledge_sources WHERE item_id IN ('k1', 'k2')",
    ).join(' | ');
    assert.match(dksSelectPlan, /SEARCH dashboard_knowledge_sources USING (COVERING )?INDEX dashboard_knowledge_sources_item/);
    assert.doesNotMatch(dksSelectPlan, /\bSCAN dashboard_knowledge_sources\b/);

    const dksDeletePlan = planDetails(
      after,
      "DELETE FROM dashboard_knowledge_sources WHERE item_id IN ('k1', 'k2')",
    ).join(' | ');
    assert.match(dksDeletePlan, /SEARCH dashboard_knowledge_sources USING (COVERING )?INDEX dashboard_knowledge_sources_item/);
    assert.doesNotMatch(dksDeletePlan, /\bSCAN dashboard_knowledge_sources\b/);
  } finally {
    after.close();
  }
});

test('#1769: bounded TTL purge (LIMIT 500) cleans expired user_sessions, github_repo_cache, and conversation_claims without touching active rows', async () => {
  assert.equal(TTL_PURGE_LIMIT, 500);
  assert.equal(CONVERSATION_CLAIMS_PURGE_LIMIT, 500);

  const db = openMigratedDb();
  const d1 = fakeD1(db);
  const sql = d1Sql(d1);
  const nowMs = Date.parse('2026-11-26T12:00:00.000Z');
  const nowIso = new Date(nowMs).toISOString();
  const expiredIso = new Date(nowMs - 60_000).toISOString();
  const activeIso = new Date(nowMs + 3600_000).toISOString();
  const oldClaimIso = new Date(nowMs - (CONVERSATION_CLAIMS_RETENTION_DAYS + 1) * 86_400_000).toISOString();
  const recentClaimIso = new Date(nowMs - (CONVERSATION_CLAIMS_RETENTION_DAYS - 1) * 86_400_000).toISOString();

  try {
    // Seed user + 550 expired sessions + 3 active sessions.
    db.prepare("INSERT INTO users (id, email, created_at, status) VALUES ('u1', 'u1@example.org', ?, 'active')").run(expiredIso);
    const insSession = db.prepare('INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)');
    for (let i = 0; i < 550; i++) insSession.run(`exp_${i}`, 'u1', expiredIso, i === 0 ? nowIso : expiredIso, expiredIso);
    for (let i = 0; i < 3; i++) insSession.run(`act_${i}`, 'u1', expiredIso, activeIso, expiredIso);

    // Seed 550 expired github_repo_cache rows + 3 active rows.
    const insRepo = db.prepare('INSERT INTO github_repo_cache (repo, sha, body, expires_at) VALUES (?, ?, ?, ?)');
    for (let i = 0; i < 550; i++) {
      const sha = i.toString(16).padStart(40, '0');
      insRepo.run(`octo/exp-${i}`, sha, 'cached', i === 0 ? nowMs : nowMs - 1000);
    }
    for (let i = 0; i < 3; i++) {
      const sha = i.toString(16).padStart(40, 'a');
      insRepo.run(`octo/act-${i}`, sha, 'live', nowMs + 60_000);
    }

    // Seed 550 expired conversation_claims rows + 3 recent rows.
    const insClaim = db.prepare('INSERT INTO conversation_claims (chat, message, time) VALUES (?, ?, ?)');
    for (let i = 0; i < 550; i++) insClaim.run('group:10001', `old_${i}`, oldClaimIso);
    for (let i = 0; i < 3; i++) insClaim.run('group:10001', `new_${i}`, recentClaimIso);

    const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

    // Pass 1: bounded at 500 each.
    assert.equal(await purgeExpiredSessions({ DB: d1 }, nowMs), 500);
    assert.equal(count('user_sessions'), 53);
    assert.equal(await purgeExpiredGithubRepoCache({ DB: d1 }, nowMs), 500);
    assert.equal(count('github_repo_cache'), 53);
    assert.equal(await purgeExpiredConversationClaims(sql, nowMs), 500);
    assert.equal(count('conversation_claims'), 53);

    // Pass 2: drains remaining 50 expired rows; active rows untouched.
    assert.deepEqual(await purgeExpiredD1({ DB: d1 }, nowMs), { sessions: 50, githubRepoCache: 50 });
    assert.equal(await purgeExpiredConversationClaims(sql, nowMs), 50);

    assert.deepEqual(
      (db.prepare('SELECT token_hash FROM user_sessions ORDER BY token_hash').all() as { token_hash: string }[]).map((r) => r.token_hash),
      ['act_0', 'act_1', 'act_2'],
    );
    assert.deepEqual(
      (db.prepare('SELECT repo FROM github_repo_cache ORDER BY repo').all() as { repo: string }[]).map((r) => r.repo),
      ['octo/act-0', 'octo/act-1', 'octo/act-2'],
    );
    assert.deepEqual(
      (db.prepare('SELECT message FROM conversation_claims ORDER BY message').all() as { message: string }[]).map((r) => r.message),
      ['new_0', 'new_1', 'new_2'],
    );

    // Pass 3: idempotent no-op when nothing is expired.
    assert.deepEqual(await purgeExpiredD1({ DB: d1 }, nowMs), { sessions: 0, githubRepoCache: 0 });
    assert.equal(await purgeExpiredConversationClaims(sql, nowMs), 0);
  } finally {
    db.close();
  }
});

test('#1769: gateway scheduled() and group-agent SEAL_CRON wire bounded TTL cleanup cleanly', async () => {
  const db = openMigratedDb();
  const d1 = fakeD1(db);
  const pastIso = '2020-01-01T00:00:00.000Z';
  const futureIso = '2099-01-01T00:00:00.000Z';

  try {
    db.prepare("INSERT INTO users (id, email, created_at, status) VALUES ('u1', 'u1@example.org', ?, 'active')").run(pastIso);
    db.prepare('INSERT INTO user_sessions VALUES (?, ?, ?, ?, ?)').run('old_s', 'u1', pastIso, pastIso, pastIso);
    db.prepare('INSERT INTO user_sessions VALUES (?, ?, ?, ?, ?)').run('live_s', 'u1', pastIso, futureIso, pastIso);
    db.prepare('INSERT INTO github_repo_cache VALUES (?, ?, ?, ?)').run('octo/old', '1'.repeat(40), 'x', 1);
    db.prepare('INSERT INTO github_repo_cache VALUES (?, ?, ?, ?)').run('octo/live', '2'.repeat(40), 'x', Date.now() + 3600_000);
    db.prepare('INSERT INTO conversation_claims VALUES (?, ?, ?)').run('group:10001', 'old_m', pastIso);
    db.prepare('INSERT INTO conversation_claims VALUES (?, ?, ?)').run('group:10001', 'live_m', futureIso);

    const gwWaits: Promise<unknown>[] = [];
    await gatewayWorker.scheduled({ cron: '*/10 * * * *' }, { DB: d1 }, { waitUntil: (p: Promise<unknown>) => gwWaits.push(p) });
    await Promise.all(gwWaits);

    assert.deepEqual(
      (db.prepare('SELECT token_hash FROM user_sessions').all() as { token_hash: string }[]).map((r) => r.token_hash),
      ['live_s'],
    );
    assert.deepEqual(
      (db.prepare('SELECT repo FROM github_repo_cache').all() as { repo: string }[]).map((r) => r.repo),
      ['octo/live'],
    );

    const origLog = console.log;
    console.log = () => {};
    try {
      const grpWaits: Promise<unknown>[] = [];
      await groupWorker.scheduled(
        { cron: SEAL_CRON },
        { DB: d1, CLOUD_GROUPS: '10001' } as never,
        { waitUntil: (p: Promise<unknown>) => grpWaits.push(p) },
      );
      await Promise.all(grpWaits);
    } finally {
      console.log = origLog;
    }

    assert.deepEqual(
      (db.prepare('SELECT message FROM conversation_claims').all() as { message: string }[]).map((r) => r.message),
      ['live_m'],
    );
  } finally {
    db.close();
  }
});
