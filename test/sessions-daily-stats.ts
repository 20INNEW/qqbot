import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { SessionEntry } from '../src/session-types.js';

const { nodeSql } = await import('../src/db/sql.js');
const { DAY_TOPICS, TOPIC_TOKENS, UPSERT_DAILY_SQL, dailyBatches, readDailyRows, upsertDailyRows } = await import('../src/sessions/daily-stats-row.js');
const { rollupMessages } = await import('../src/sessions/daily-stats-core.js');
const { readDailyStats, statsFromRows } = await import('../src/sessions/daily-stats-read.js');
const { clearRawCache, listKeys } = await import('../src/dashboard/cloud-projection.js');
const { R2Error, failureReason, rollCloudSessions, runDailyStatsJob } = await import('../src/group-agent/daily-stats-job.js');
const { pseudonymHashAsync, storeDayOf } = await import('../src/dashboard/message-rules.js');
const { fakeD1 } = await import('./fake-d1.js');
const { createHash } = await import('node:crypto');

const MIGRATION = fs.readFileSync('gateway/migrations/0068_session_daily_stats_by_group.sql', 'utf8');
const NOW = Date.parse('2026-10-06T00:00:00Z');

function database() {
  const raw = new DatabaseSync(':memory:');
  raw.exec(MIGRATION);
  return { raw, sql: nodeSql(raw) };
}

let seq = 0;
const row = (t: string, role: 'user' | 'bot', userId: number, groupId: number, text = `合成消息 ${++seq} 讨论缓存的命中率`): SessionEntry =>
  ({ t, kind: 'group', role, groupId, userId, text, ...(role === 'bot' ? { turnId: `turn-${seq}` } : {}) });

test('upsert: idempotent, a newer bigger day replaces the row, an older smaller one does not, nothing deletes', async () => {
  const { raw, sql } = database();
  const rows = rollupMessages([
    { id: 'a', t: '2026-10-02T01:00:00.000Z', role: 'user', speaker: '群友1', text: '第一条合成消息' },
    { id: 'b', t: '2026-10-02T02:00:00.000Z', role: 'bot', speaker: 'bot', text: '回答' },
  ], NOW);
  assert.equal(await upsertDailyRows(sql, rows), 1);
  const stored = raw.prepare('SELECT * FROM session_daily_stats_by_group').all();
  assert.equal(await upsertDailyRows(sql, rows), 0, 'same sig: no write');
  assert.equal(await upsertDailyRows(sql, rollupMessages([{ id: 'a', t: '2026-10-02T01:00:00.000Z', role: 'user', speaker: '群友1', text: 'x' }], NOW + 1)), 0, 'fewer messages: kept');
  assert.deepEqual(raw.prepare('SELECT * FROM session_daily_stats_by_group').all(), stored);
  const more = rollupMessages([
    { id: 'a', t: '2026-10-02T01:00:00.000Z', role: 'user', speaker: '群友1', text: '第一条合成消息' },
    { id: 'b', t: '2026-10-02T02:00:00.000Z', role: 'bot', speaker: 'bot', text: '回答' },
    { id: 'c', t: '2026-10-02T03:00:00.000Z', role: 'user', speaker: '群友2', text: '第二条合成消息' },
  ], NOW + 2);
  assert.equal(await upsertDailyRows(sql, more), 1);
  assert.deepEqual(await readDailyRows(sql, '2026-10-01', '2026-10-03'), more);
  assert.doesNotMatch(UPSERT_DAILY_SQL, /\bdelete\b/i);
});

test('the schema refuses rows that are not a day summary', () => {
  const { raw } = database();
  const ok = ["'2026-10-01'", "''", '1', '0', "'t'", "'t'", "'[]'", "'[]'", `'${'a'.repeat(64)}'`, "'t'"];
  const insert = (vals: string[]) => raw.exec(`INSERT INTO session_daily_stats_by_group VALUES (${vals.join(',')})`);
  assert.throws(() => insert(ok.with(0, "'Oct 1'")));
  assert.throws(() => insert(ok.with(2, '-1')));
  assert.throws(() => insert(ok.with(6, "'{}'")));
  assert.throws(() => insert(ok.with(7, "'not json'")));
  assert.throws(() => insert(ok.with(8, "'short'")));
  assert.throws(() => insert(ok.with(1, "'10000000'")), 'a group key is 16 hex or empty, never a bare group id');
  assert.throws(() => insert(ok.with(1, "'ABCDEFABCDEFABCD'")));
  insert(ok);
  insert(ok.with(1, "'0123456789abcdef'"));
  assert.throws(() => insert(ok.with(1, "'0123456789abcdef'")), 'one row per (day, group)');
  const columns = (raw.prepare('PRAGMA table_info(session_daily_stats_by_group)').all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(columns, ['day', 'grp', 'user_count', 'bot_count', 'min_t', 'max_t', 'speakers', 'topics', 'source_sig', 'rolled_at']);
});

test('a read is one primary-key range, one row per group per day', () => {
  const { raw } = database();
  const plan = (raw.prepare("EXPLAIN QUERY PLAN SELECT day FROM session_daily_stats_by_group WHERE day >= '2026-09-10' AND day <= '2026-09-16' ORDER BY day, grp").all() as { detail: string }[]).map((r) => r.detail).join('\n');
  assert.match(plan, /SEARCH session_daily_stats_by_group USING (COVERING )?INDEX sqlite_autoindex_session_daily_stats_by_group_1 \(day>\? AND day<\?\)/, plan);
});

test('rows stay bounded: topics per day, tokens per topic, request size', async () => {
  const messages = Array.from({ length: 3000 }, (_, i) => ({ id: `m${i}`, t: new Date(Date.parse('2026-10-02T00:00:00Z') + i * 1000).toISOString(), role: 'user' as const, speaker: `群友${i % 300}`, text: Array.from({ length: 12 }, (_, k) => String.fromCharCode(0x4e00 + ((i * 12 + k) * 7919) % 20000)).join('') }));
  const [r] = rollupMessages(messages, NOW);
  assert.equal(r.topics.length, DAY_TOPICS);
  assert.ok(r.topics.every((t) => t.tokens.length <= TOPIC_TOKENS));
  const { sql } = database();
  const many = Array.from({ length: 30 }, (_, i) => ({ ...r, day: `2026-09-${String(i + 1).padStart(2, '0')}` }));
  for (const batch of dailyBatches(sql, many)) assert.ok(batch.length <= 50);
  assert.equal(await upsertDailyRows(sql, many), 30);
});

// #887: the group Worker rolls R2 segments and D1 group_messages. Synthetic segments only.
const KV_STATE = "CREATE TABLE IF NOT EXISTS kv_state (namespace TEXT NOT NULL CHECK(length(namespace) BETWEEN 1 AND 64), key TEXT NOT NULL CHECK(length(key) BETWEEN 1 AND 128), value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (namespace, key)) STRICT;";
const PSEUDONYMS = fs.readFileSync('gateway/migrations/0014_dashboard_store.sql', 'utf8');
const G10 = 'cloud-groups/10/';
const G20 = 'cloud-groups/20/';
const shaHex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const asLines = (rows: object[]) => new TextEncoder().encode(rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

function memoryBucket() {
  const objects = new Map<string, Uint8Array>();
  const reads: string[] = [];
  let lists = 0;
  return {
    reads,
    lists: () => lists,
    async list({ prefix, startAfter, cursor }: { prefix: string; startAfter?: string; cursor?: string }) {
      lists++;
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix) && (!startAfter || k > startAfter)).sort();
      const start = cursor ? Number(cursor) : 0;
      const page = keys.slice(start, start + 1);
      const truncated = start + 1 < keys.length;
      return { objects: page.map((key) => ({ key })), truncated, ...(truncated ? { cursor: String(start + 1) } : {}) };
    },
    async get(key: string) {
      reads.push(key);
      const bytes = objects.get(key);
      return bytes ? { arrayBuffer: async () => bytes.slice().buffer } : null;
    },
    put(key: string, bytes: Uint8Array) { objects.set(key, bytes); },
  };
}

function putPart(b: ReturnType<typeof memoryBucket>, root: string, day: string, seq: number, entry: SessionEntry) {
  const bytes = asLines([entry]);
  b.put(`${root}sessions/${day}/part-${seq}-${shaHex(bytes)}.jsonl`, bytes);
  return bytes;
}

function putHistory(b: ReturnType<typeof memoryBucket>, root: string, day: string, upto: number, parts: Uint8Array[]) {
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { bytes.set(part, at); at += part.length; }
  b.put(`${root}history/${day}/upto-${upto}.jsonl`, bytes);
}

function seenDb() {
  const { raw, sql } = database();
  raw.exec(KV_STATE);
  return { raw, sql };
}

test('#887: listing one day stops at the next day', async () => {
  const b = memoryBucket();
  const digest = 'ab'.repeat(32);
  for (const day of ['2026-10-01', '2026-10-02', '2026-10-03']) b.put(`${G10}sessions/${day}/part-1-${digest}.jsonl`, asLines([]));
  clearRawCache();
  const listed = await listKeys(b, 10, '2026-10-01', '2026-10-01');
  assert.deepEqual(listed.map((item) => item.day), ['2026-10-01']);
  assert.equal(b.lists(), 2, 'the page that starts the next day ends the list');
});

test('#887: Worker rolls R2 segments day by day, including a cross-day segment, an empty day and a re-run', async () => {
  assert.equal(storeDayOf('2026-10-01T13:59:59.000Z'), '2026-10-01');
  assert.equal(storeDayOf('2026-10-01T14:00:00.000Z'), '2026-10-02');
  assert.equal(storeDayOf('2026-10-06T00:00:00.000Z'), '2026-10-06');
  const labels = new Map([[1001, '群友1'], [1002, '群友2'], [1003, '群友3'], [1004, '群友4'], [1007, '群友7']]);
  const speakerOf = (id: number) => labels.get(id) ?? '群友0';
  const late = row('2026-10-01T13:59:59.000Z', 'user', 1001, 10, '第一天晚上的合成消息讨论缓存');
  const crossed = row('2026-10-01T14:00:00.000Z', 'user', 1002, 10, '跨过墨尔本午夜的合成消息');
  const misfiled = row('2026-10-03T02:00:00.000Z', 'user', 1007, 10, '分段键在另一天的合成消息讨论缓存');
  const bot02 = row('2026-10-02T03:00:00.000Z', 'bot', 1, 10, '第二天的合成回复');
  const u1 = row('2026-10-02T04:00:00.000Z', 'user', 1001, 20, '缓存命中率怎么算比较合理');
  const u2 = row('2026-10-02T04:05:00.000Z', 'user', 1001, 20, '缓存命中率怎么算比较合理呢');
  const u3 = row('2026-10-02T04:06:00.000Z', 'user', 1003, 20, '缓存命中率怎么算比较合理啊');
  const u4 = row('2026-10-02T04:07:00.000Z', 'user', 1004, 20, '缓存命中率的另一条合成讨论');
  const bot03 = row('2026-10-03T01:00:00.000Z', 'bot', 1, 20, '第三天的合成回复');
  const privateOnly = { ...row('2026-10-05T02:00:00.000Z', 'user', 1006, 10, '私聊不进汇总'), kind: 'private' as const };
  const today = row('2026-10-06T00:00:00.000Z', 'user', 1001, 10, '今天的合成消息讨论缓存');
  const b = memoryBucket();
  const p1 = putPart(b, G10, '2026-10-01', 1, late);
  const p2 = putPart(b, G10, '2026-10-01', 2, crossed);
  putHistory(b, G10, '2026-10-01', 2, [p1, p2]);
  putPart(b, G10, '2026-10-01', 3, misfiled);
  putHistory(b, G10, '2026-10-02', 1, [putPart(b, G10, '2026-10-02', 1, bot02)]);
  const q1 = putPart(b, G20, '2026-10-02', 1, u1);
  const q2 = putPart(b, G20, '2026-10-02', 2, u2);
  const q3 = putPart(b, G20, '2026-10-02', 3, u3);
  putHistory(b, G20, '2026-10-02', 3, [q1, q2, q3]);
  putPart(b, G20, '2026-10-02', 4, u4);
  putHistory(b, G20, '2026-10-03', 1, [putPart(b, G20, '2026-10-03', 1, bot03)]);
  putPart(b, G10, '2026-10-05', 1, privateOnly);
  putPart(b, G10, '2026-10-06', 1, today);
  const { raw, sql } = seenDb();
  clearRawCache();
  try {
    const first = await rollCloudSessions({ bucket: b, groups: [10, 20], now: NOW, speakerOf, sql, maxObjects: 2000 });
    assert.deepEqual([...new Set(first.rows.map((r) => r.day))], ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-06']);
    assert.deepEqual(first.rows.map((r) => r.day), ['2026-10-01', '2026-10-02', '2026-10-02', '2026-10-03', '2026-10-03', '2026-10-06'], 'one row per group per day');
    assert.equal(first.rows.some((r) => r.day === '2026-10-04' || r.day === '2026-10-05'), false);
    assert.equal(first.written, first.rows.length);
    assert.equal(first.skipped.length, 0);
    const keys = first.keys.join('\n');
    assert.match(keys, /cloud-groups\/10\/history\/2026-10-01\/upto-2\.jsonl/);
    assert.match(keys, /cloud-groups\/10\/sessions\/2026-10-01\/part-3-/);
    assert.doesNotMatch(keys, /cloud-groups\/10\/sessions\/2026-10-01\/part-[12]-/);
    assert.match(keys, /cloud-groups\/20\/history\/2026-10-02\/upto-3\.jsonl/);
    assert.match(keys, /cloud-groups\/20\/sessions\/2026-10-02\/part-4-/);
    assert.doesNotMatch(keys, /cloud-groups\/20\/sessions\/2026-10-02\/part-[123]-/);
    assert.deepEqual([...b.reads].sort(), [...first.keys].sort());
    const stored = raw.prepare('SELECT day, user_count, bot_count FROM session_daily_stats_by_group ORDER BY day').all();
    const again = await rollCloudSessions({ bucket: b, groups: [10, 20], now: NOW, speakerOf, sql, maxObjects: 2000 });
    assert.equal(again.written, 0);
    assert.equal(again.keys.some((key) => /2026-10-0[123]/.test(key)), false, 'a sealed day is not fetched again');
    assert.deepEqual(raw.prepare('SELECT day, user_count, bot_count FROM session_daily_stats_by_group ORDER BY day').all(), stored);
    const seen = (raw.prepare("SELECT key AS day FROM kv_state WHERE namespace = 'daily_stats_seen' ORDER BY key").all() as { day: string }[]).map((r) => r.day);
    assert.deepEqual(seen, ['2026-10-01', '2026-10-02', '2026-10-03']);
  } finally { clearRawCache(); }
});

test('#1172 第 2 步: with every group whole in D1 the rows come from group_messages, and a day is read again only when it changed', async () => {
  const { rowStatements, writeStatements } = await import('../src/group-agent/group-messages.js');
  const labels = new Map([[1001, '群友1'], [1002, '群友2'], [1003, '群友3']]);
  const speakerOf = (id: number) => labels.get(id) ?? '群友0';
  const kept = [
    row('2026-10-01T13:59:59.000Z', 'user', 1001, 10, '第一天晚上的合成消息讨论缓存'),
    row('2026-10-01T14:00:00.000Z', 'user', 1002, 10, '跨过墨尔本午夜的合成消息'),
    row('2026-10-02T03:00:00.000Z', 'bot', 1, 10, '第二天的合成回复'),
    row('2026-10-02T04:00:00.000Z', 'user', 1001, 20, '缓存命中率怎么算比较合理'),
    row('2026-10-02T04:05:00.000Z', 'user', 1003, 20, '缓存命中率怎么算比较合理呢'),
    row('2026-10-03T01:00:00.000Z', 'bot', 1, 20, '第三天的合成回复'),
    { ...row('2026-10-03T02:00:00.000Z', 'user', 1002, 10, '收录：私有的合成消息'), privateKnowledge: true },
    row('2026-10-06T00:00:00.000Z', 'user', 1001, 10, '今天的合成消息讨论缓存'),
  ];
  const late = row('2026-10-02T05:00:00.000Z', 'user', 1003, 20, '晚到的合成消息讨论缓存');
  const { raw, sql } = seenDb();
  for (const file of ['0050_group_messages.sql', '0051_group_messages_backfill.sql']) raw.exec(fs.readFileSync(`gateway/migrations/${file}`, 'utf8'));
  const write = async (rows: SessionEntry[]) => { for (const g of [10, 20]) await writeStatements(sql, await rowStatements(sql, rows.filter((r) => r.groupId === g) as any, g, { source: 'backfill', now: new Date(NOW).toISOString() })); };
  await write(kept);
  const complete = (group: number, flag: number, target = raw) => target.prepare("INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('group_messages_backfill', ?, ?, '2026-10-06T00:00:00.000Z') ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value").run(String(group), JSON.stringify({ through_day: '2026-10-05', live_day: '2026-10-05', complete: flag, copied: 0 }));
  complete(10, 1);
  complete(20, 0);
  const b = memoryBucket();
  clearRawCache();
  try {
    assert.equal((await rollCloudSessions({ bucket: b, groups: [10, 20], now: NOW, speakerOf, sql })).source, 'r2');
    complete(20, 1);
    const lists = b.lists();
    const first = await rollCloudSessions({ bucket: b, groups: [10, 20], now: NOW, speakerOf, sql });
    assert.equal(first.source, 'd1');
    assert.deepEqual(first.rows.map((r) => r.day), ['2026-10-01', '2026-10-02', '2026-10-02', '2026-10-03', '2026-10-06'], 'one row per group per day');
    assert.deepEqual({ lists: b.lists() - lists, reads: b.reads.length, keys: first.keys }, { lists: 0, reads: 0, keys: [] });
    const seen = () => (raw.prepare("SELECT key AS day, value AS seal_sig FROM kv_state WHERE namespace = 'daily_stats_seen' ORDER BY key").all() as { day: string; seal_sig: string }[]);
    assert.deepEqual(seen().map((r) => r.day), ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-06']);
    assert.ok(seen().every((r) => /^[0-9a-f]{64}$/.test(r.seal_sig)));
    const again = await rollCloudSessions({ bucket: b, groups: [10, 20], now: NOW, speakerOf, sql });
    assert.equal(again.written, 0);
    assert.deepEqual(again.rows.map((r) => r.day), ['2026-10-06']);
    await write([late]);
    const third = await rollCloudSessions({ bucket: b, groups: [10, 20], now: NOW, speakerOf, sql });
    assert.deepEqual([...new Set(third.rows.map((r) => r.day))], ['2026-10-02', '2026-10-06']);
    assert.equal(third.written, 1);
    assert.equal((await readDailyRows(sql, '2026-10-02', '2026-10-02')).find((r) => r.userCount === 3)?.userCount, 3);
    const bare = seenDb();
    complete(10, 1, bare.raw);
    complete(20, 1, bare.raw);
    const logs: string[] = [];
    const fallback = await rollCloudSessions({ bucket: b, groups: [10, 20], now: NOW, speakerOf, sql: bare.sql, log: (event, data) => logs.push(JSON.stringify({ event, ...data })) });
    assert.equal(fallback.source, 'r2');
    assert.deepEqual(logs.map((l) => Object.keys(JSON.parse(l)).sort()), [['event', 'name', 'reader']]);
    assert.match(logs[0], /"reader":"daily_stats"/);
  } finally { clearRawCache(); }
});

test('#887: a day that does not fit the object budget is left unread, then completes on the next full run', async () => {
  const speakerOf = (id: number) => (id === 1001 ? '群友1' : '群友2');
  const older = row('2026-10-02T03:00:00.000Z', 'user', 1001, 10, '已封存那天的合成消息讨论缓存');
  const todays = [1, 2, 3, 4, 5].map((n) => row(`2026-10-06T0${n}:00:00.000Z`, 'user', 1001, 10, `今天第 ${n} 条合成消息讨论缓存`));
  const b = memoryBucket();
  putHistory(b, G10, '2026-10-02', 1, [putPart(b, G10, '2026-10-02', 1, older)]);
  todays.forEach((entry, i) => putPart(b, G10, '2026-10-06', i + 1, entry));
  const { raw, sql } = seenDb();
  clearRawCache();
  try {
    const first = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, speakerOf, sql, maxObjects: 1 });
    assert.deepEqual(first.skipped, ['2026-10-06']);
    assert.deepEqual(first.rows.map((r) => r.day), ['2026-10-02']);
    assert.deepEqual((raw.prepare('SELECT day FROM session_daily_stats_by_group').all() as { day: string }[]).map((r) => r.day), ['2026-10-02']);
    const second = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, speakerOf, sql, maxObjects: 2000 });
    assert.deepEqual(second.rows.map((r) => r.day), ['2026-10-06']);
    assert.equal((await readDailyRows(sql, '2026-10-06', '2026-10-06'))[0].userCount, 5);
  } finally { clearRawCache(); }
});

test('#887: the cron writes nothing unless CLOUD_DAILY_STATS=on, and a missing pseudonym writes nothing', async () => {
  let touched = false;
  const env = {
    CLOUD_DAILY_STATS: 'off',
    CLOUD_GROUPS: '10',
    DASHBOARD_GROUPS: '10',
    get DB() { touched = true; return undefined; },
    get SESSION_BUCKET() { touched = true; return undefined; },
  };
  assert.equal(await runDailyStatsJob(env, NOW), undefined);
  assert.equal(touched, false);

  const secret = 'synthetic-fixture-only';
  const { raw, sql } = seenDb();
  raw.exec(PSEUDONYMS);
  const hash = await pseudonymHashAsync(secret, 1001);
  raw.prepare('INSERT INTO dashboard_pseudonyms (hash, seq) VALUES (?, ?)').run(hash, 3);
  const entry = row('2026-10-06T00:00:00.000Z', 'user', 1001, 10, '化名来自 D1 的合成消息');
  const b = memoryBucket();
  putPart(b, G10, '2026-10-06', 1, entry);
  const jobEnv = {
    CLOUD_DAILY_STATS: 'on',
    CLOUD_GROUPS: '10',
    DASHBOARD_GROUPS: '10',
    DASHBOARD_PSEUDONYM_SECRET: secret,
    DB: fakeD1(raw),
    SESSION_BUCKET: b,
  };
  clearRawCache();
  try {
    const logs: string[] = [];
    const done = await runDailyStatsJob(jobEnv, NOW, (event, data) => logs.push(`${event} ${JSON.stringify(data)}`));
    assert.equal(done?.status, 'done');
    assert.equal(logs.some((line) => line.includes('化名来自')), false);
    const stored = await readDailyRows(sql, '2026-10-06', '2026-10-06');
    assert.equal(stored.length, 1);
    assert.deepEqual(stored[0].speakers, ['群友3']);
    raw.prepare('DELETE FROM dashboard_pseudonyms').run();
    raw.prepare('DELETE FROM session_daily_stats_by_group').run();
    raw.prepare("DELETE FROM kv_state WHERE namespace = 'daily_stats_seen'").run();
    clearRawCache();
    const missing = await runDailyStatsJob(jobEnv, NOW, () => {});
    assert.equal(missing?.status, 'pseudonym_missing');
    assert.equal((raw.prepare('SELECT COUNT(*) AS n FROM session_daily_stats_by_group').get() as { n: number }).n, 0);
  } finally { clearRawCache(); }
});

// ---- #887 follow-up: failure reasons, per-day alias gaps, unsealed older days, origin leaves cloud groups out.

const rowsOf = (raw: DatabaseSync) => (raw.prepare('SELECT day FROM session_daily_stats_by_group ORDER BY day').all() as { day: string }[]).map((r) => r.day);

test('#887: a thrown error is logged with its class, not as not_configured', async () => {
  const b = memoryBucket();
  const base = { CLOUD_DAILY_STATS: 'on', CLOUD_GROUPS: '10', DASHBOARD_GROUPS: '10', DASHBOARD_PSEUDONYM_SECRET: 'synthetic-fixture-only', SESSION_BUCKET: b };
  const unconfigured = await runDailyStatsJob({ ...base, DB: undefined } as never, NOW, () => {});
  assert.deepEqual(unconfigured, { status: 'not_configured' });

  // 0068 not applied: the seen table is read first and does not exist.
  const bare = new DatabaseSync(':memory:');
  const logs: string[] = [];
  const schema = await runDailyStatsJob({ ...base, DB: fakeD1(bare) } as never, NOW, (event, data) => logs.push(`${event} ${JSON.stringify(data)}`));
  assert.equal(schema?.status, 'failed');
  assert.equal(schema?.reason, 'd1_schema_missing');
  assert.deepEqual(logs, ['cloud_daily_stats_failed {"status":"failed","reason":"d1_schema_missing"}']);

  const broken = { ...b, list: async () => { throw new TypeError('synthetic boom'); } };
  const { raw } = seenDb();
  const other = await runDailyStatsJob({ ...base, SESSION_BUCKET: broken, DB: fakeD1(raw) } as never, NOW, () => {});
  assert.equal(other?.status, 'failed');
  assert.equal(other?.reason, 'r2_error', 'anything the bucket throws is R2, whatever its class or text (#1275)');
  const native = { ...b, list: async () => { throw new Error('synthetic failure'); } };
  assert.equal((await runDailyStatsJob({ ...base, SESSION_BUCKET: native, DB: fakeD1(raw) } as never, NOW, () => {}))?.reason, 'r2_error', 'a native R2 error is not recorded as the class name Error');
  // Not from R2: a program bug whose text mentions R2 or a bucket is its own class.
  assert.equal(failureReason(new TypeError('cannot read bucket of undefined')), 'TypeError');
  assert.equal(failureReason(new RangeError('R2 key out of range')), 'RangeError');
  assert.equal(failureReason(new R2Error(new Error('x'))), 'r2_error');

  const spoken = memoryBucket();
  putPart(spoken, G10, '2026-10-06', 1, row('2026-10-06T00:30:00.000Z', 'user', 1001, 10, '没有密钥时的合成消息'));
  clearRawCache();
  const noSecret = await runDailyStatsJob({ ...base, SESSION_BUCKET: spoken, DASHBOARD_PSEUDONYM_SECRET: undefined, DB: fakeD1(raw) } as never, NOW, () => {});
  assert.equal(noSecret?.status, 'pseudonym_missing');
  assert.equal(noSecret?.reason, 'secret_missing');
});

test('#887: a member without a pseudonym skips only the days they spoke on', async () => {
  const names = new Map([[1001, '群友1']]);
  const loadSpeakers = async (ids: readonly number[]) => new Map(ids.filter((id) => names.has(id)).map((id) => [id, names.get(id)!] as const));
  const ok = row('2026-10-02T03:00:00.000Z', 'user', 1001, 10, '有别名的人在这天讨论缓存');
  const gap = row('2026-10-03T03:00:00.000Z', 'user', 2002, 10, '没有别名的人在这天讨论缓存');
  const botGap = row('2026-10-03T04:00:00.000Z', 'bot', 0, 10, '同一天的机器人回复');
  const after = row('2026-10-04T03:00:00.000Z', 'user', 1001, 10, '之后一天又有别名的人发言');
  const b = memoryBucket();
  for (const [day, e] of [['2026-10-02', ok], ['2026-10-03', gap], ['2026-10-04', after]] as const) putHistory(b, G10, day, 1, [putPart(b, G10, day, 1, e)]);
  putPart(b, G10, '2026-10-03', 2, botGap);
  const { raw, sql } = seenDb();
  clearRawCache();
  const first = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, loadSpeakers, sql });
  assert.deepEqual(first.rows.map((r) => r.day), ['2026-10-02', '2026-10-04']);
  assert.deepEqual(first.aliasMissing, ['2026-10-03']);
  assert.deepEqual(rowsOf(raw), ['2026-10-02', '2026-10-04']);
  const seen = (raw.prepare("SELECT key AS day FROM kv_state WHERE namespace = 'daily_stats_seen' ORDER BY key").all() as { day: string }[]).map((r) => r.day);
  assert.deepEqual(seen, ['2026-10-02', '2026-10-04'], 'the gap day is not remembered, so it is read again');

  names.set(2002, '群友2');
  clearRawCache();
  const second = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, loadSpeakers, sql });
  assert.deepEqual(second.aliasMissing, []);
  assert.deepEqual(rowsOf(raw), ['2026-10-02', '2026-10-03', '2026-10-04']);
  clearRawCache();
});

test('#887: the job still writes the other days and reports pseudonym_missing with counts', async () => {
  const secret = 'synthetic-fixture-only';
  const { raw } = seenDb();
  raw.exec(PSEUDONYMS);
  raw.prepare('INSERT INTO dashboard_pseudonyms (hash, seq) VALUES (?, ?)').run(await pseudonymHashAsync(secret, 1001), 1);
  const b = memoryBucket();
  putPart(b, G10, '2026-10-05', 1, row('2026-10-05T03:00:00.000Z', 'user', 1001, 10, '已有化名那天的合成消息'));
  putPart(b, G10, '2026-10-06', 1, row('2026-10-06T00:30:00.000Z', 'user', 2002, 10, '还没有化名那天的合成消息'));
  clearRawCache();
  const run = await runDailyStatsJob({ CLOUD_DAILY_STATS: 'on', CLOUD_GROUPS: '10', DASHBOARD_GROUPS: '10', DASHBOARD_PSEUDONYM_SECRET: secret, DB: fakeD1(raw), SESSION_BUCKET: b } as never, NOW, () => {});
  assert.equal(run?.status, 'pseudonym_missing');
  assert.equal(run?.aliasMissing, 1);
  assert.equal(run?.days, 1);
  assert.deepEqual(rowsOf(raw), ['2026-10-05']);
  clearRawCache();
});

test('#887: an older day with no history object yet is read from its parts, and read again until it seals', async () => {
  const speakerOf = () => '群友1';
  const e1 = row('2026-10-02T03:00:00.000Z', 'user', 1001, 10, '还没封存那天的第一条合成消息');
  const e2 = row('2026-10-02T04:00:00.000Z', 'user', 1001, 10, '还没封存那天的第二条合成消息');
  const b = memoryBucket();
  const p1 = putPart(b, G10, '2026-10-02', 1, e1);
  const { raw, sql } = seenDb();
  clearRawCache();
  const first = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, speakerOf, sql });
  assert.deepEqual(first.rows.map((r) => r.day), ['2026-10-02']);
  assert.equal(first.rows[0]?.userCount, 1);
  assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM kv_state WHERE namespace = 'daily_stats_seen'").get() as { n: number }).n, 0, 'an unsealed day is not remembered');

  const p2 = putPart(b, G10, '2026-10-02', 2, e2);
  clearRawCache();
  const second = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, speakerOf, sql });
  assert.equal(second.rows[0]?.userCount, 2, 'a late part of the unsealed day is counted');

  putHistory(b, G10, '2026-10-02', 2, [p1, p2]);
  clearRawCache();
  const third = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, speakerOf, sql });
  assert.equal(third.rows[0]?.userCount, 2);
  assert.equal(third.written, 0);
  clearRawCache();
  const fourth = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, speakerOf, sql });
  assert.deepEqual(fourth.keys, [], 'sealed and rolled: not fetched again');
});

// ---- #1275: one row per group per day; the trend adds the groups of a day.

test('#1275: the Worker writes 2 users and 1 bot, the origin writes 4 users, the same day: both stay and the trend adds up', async () => {
  const { raw, sql } = database();
  const msg = (id: string, t: string, role: 'user' | 'bot', speaker: string, groupId: number) => ({ id, t, role, speaker, text: `合成消息 ${id} 讨论缓存`, groupId });
  const worker = rollupMessages([msg('w1', '2026-10-02T01:00:00.000Z', 'user', '群友1', 20), msg('w2', '2026-10-02T01:05:00.000Z', 'user', '群友2', 20), msg('w3', '2026-10-02T01:06:00.000Z', 'bot', 'bot', 20)], NOW);
  const origin = rollupMessages([1, 2, 3, 4].map((n) => msg(`o${n}`, `2026-10-02T02:0${n}:00.000Z`, 'user', `群友${n + 2}`, 10)), NOW + 1);
  assert.equal(worker.length, 1);
  assert.equal(origin.length, 1);
  assert.notEqual(worker[0].group, origin[0].group);
  await upsertDailyRows(sql, worker);
  await upsertDailyRows(sql, origin);
  await upsertDailyRows(sql, worker); // a re-run of either side does not displace the other
  assert.equal((raw.prepare('SELECT COUNT(*) AS n FROM session_daily_stats_by_group').get() as { n: number }).n, 2);
  const body = await readDailyStats(sql, { from: '2026-10-01', to: '2026-10-03' }, NOW);
  assert.deepEqual(body.dailyTrend, [{ date: '2026-10-02', user: 6, bot: 1 }]);
  assert.equal(body.totalUser, 6);
  assert.equal(body.totalBot, 1);
  assert.equal(body.activeSpeakers, 6);
  assert.equal(body.rollup, 'ok');
  // The larger-row guard still holds within one group: an older, smaller snapshot of a group does not undo a newer one.
  assert.equal(await upsertDailyRows(sql, rollupMessages([msg('w1', '2026-10-02T01:00:00.000Z', 'user', '群友1', 20)], NOW + 2)), 0);
  assert.equal((await readDailyStats(sql, { from: '2026-10-02', to: '2026-10-02' }, NOW)).totalUser, 6);
  // The key is opaque: no group id in D1.
  for (const r of raw.prepare('SELECT * FROM session_daily_stats_by_group').all()) assert.doesNotMatch(JSON.stringify(r), /"(10|20)"|:(10|20)[,}]/);
});

test('#1275: statsFromRows adds a day\'s groups, drops empty rows, and takes the widest minT/maxT', () => {
  const base = { topics: [], sourceSig: 'a'.repeat(64), rolledAt: 'x' };
  const rows = [
    { ...base, day: '2026-10-02', group: 'aaaaaaaaaaaaaaaa', userCount: 2, botCount: 1, minT: '2026-10-02T02:00:00.000Z', maxT: '2026-10-02T03:00:00.000Z', speakers: ['群友1'] },
    { ...base, day: '2026-10-02', group: 'bbbbbbbbbbbbbbbb', userCount: 4, botCount: 0, minT: '2026-10-02T01:00:00.000Z', maxT: '2026-10-02T02:30:00.000Z', speakers: ['群友1', '群友2'] },
    { ...base, day: '2026-10-03', group: 'aaaaaaaaaaaaaaaa', userCount: 0, botCount: 0, minT: 'm', maxT: 'n', speakers: ['群友9'] },
  ];
  const out = statsFromRows(rows, {}, NOW);
  assert.deepEqual(out.dailyTrend, [{ date: '2026-10-02', user: 6, bot: 1 }]);
  assert.equal(out.activeSpeakers, 2);
  assert.equal(out.from, '2026-10-02T01:00:00.000Z');
  assert.equal(out.to, '2026-10-02T03:00:00.000Z');
});

test('#1275 item 3: yesterday and today are read before older unsealed days when the object budget is short', async () => {
  const speakerOf = () => '群友1';
  const old1 = row('2026-10-02T03:00:00.000Z', 'user', 1001, 10, '旧的没封存那天的第一条合成消息');
  const old2 = row('2026-10-02T04:00:00.000Z', 'user', 1001, 10, '旧的没封存那天的第二条合成消息');
  const yesterday = row('2026-10-05T03:00:00.000Z', 'user', 1001, 10, '昨天的合成消息讨论缓存');
  const today = row('2026-10-06T00:30:00.000Z', 'user', 1001, 10, '今天的合成消息讨论缓存');
  const b = memoryBucket();
  putPart(b, G10, '2026-10-02', 1, old1);
  putPart(b, G10, '2026-10-02', 2, old2); // never sealed: the seal job is down
  putPart(b, G10, '2026-10-05', 1, yesterday);
  putPart(b, G10, '2026-10-06', 1, today);
  const { sql } = seenDb();
  clearRawCache();
  const run = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, speakerOf, sql, maxObjects: 2 });
  assert.deepEqual(run.rows.map((r) => r.day), ['2026-10-05', '2026-10-06'], 'yesterday and today fit');
  assert.deepEqual(run.skipped, ['2026-10-02'], 'the old unsealed day waits');
  // A sealed backfill day is also after yesterday and today.
  const sealed = row('2026-10-03T03:00:00.000Z', 'user', 1001, 10, '已封存那天的合成消息讨论缓存');
  putHistory(b, G10, '2026-10-03', 1, [putPart(b, G10, '2026-10-03', 1, sealed)]);
  clearRawCache();
  const next = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, speakerOf, sql: seenDb().sql, maxObjects: 2 });
  assert.deepEqual(next.rows.map((r) => r.day), ['2026-10-05', '2026-10-06']);
  assert.deepEqual([...next.skipped].sort(), ['2026-10-02', '2026-10-03']);
  clearRawCache();
});

test('#1275 item 4: aliasMissing counts only days read this run, not a sealed day that was skipped', async () => {
  const names = new Map([[1001, '群友1'], [2002, '群友2']]);
  const loadSpeakers = async (ids: readonly number[]) => new Map(ids.filter((id) => names.has(id)).map((id) => [id, names.get(id)!] as const));
  const sealedEntry = row('2026-10-03T03:00:00.000Z', 'user', 2002, 10, '已封存那天的合成消息讨论缓存');
  const today = row('2026-10-06T00:30:00.000Z', 'user', 1001, 10, '今天的合成消息讨论缓存');
  // A part filed under today's key holds a message whose store day is the sealed 10-03.
  const misfiled = row('2026-10-03T04:00:00.000Z', 'user', 2002, 10, '分段键在今天、消息在已封存那天的合成消息');
  const b = memoryBucket();
  putHistory(b, G10, '2026-10-03', 1, [putPart(b, G10, '2026-10-03', 1, sealedEntry)]);
  putPart(b, G10, '2026-10-06', 1, today);
  const { sql } = seenDb();
  clearRawCache();
  const first = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, loadSpeakers, sql });
  assert.deepEqual(first.aliasMissing, []);
  putPart(b, G10, '2026-10-06', 2, misfiled);
  names.delete(2002);
  clearRawCache();
  const second = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, loadSpeakers, sql });
  assert.deepEqual(second.keys.some((k) => /2026-10-03/.test(k)), false, '10-03 is sealed and was not read');
  assert.deepEqual(second.aliasMissing, [], 'a day this run did not read is not counted');
  assert.deepEqual(second.rows.map((r) => r.day), ['2026-10-06']);
  // A day this run did read still is.
  const gap = row('2026-10-06T01:00:00.000Z', 'user', 3003, 10, '今天另一个没有化名的人的合成消息');
  putPart(b, G10, '2026-10-06', 3, gap);
  clearRawCache();
  const third = await rollCloudSessions({ bucket: b, groups: [10], now: NOW, loadSpeakers, sql });
  assert.deepEqual(third.aliasMissing, ['2026-10-06']);
  clearRawCache();
});

test('#1275 item 5: r2_error follows where the error was thrown, not words in its message', async () => {
  const b = memoryBucket();
  const { raw } = seenDb();
  const env = { CLOUD_DAILY_STATS: 'on', CLOUD_GROUPS: '10', DASHBOARD_GROUPS: '10', DASHBOARD_PSEUDONYM_SECRET: 'synthetic-fixture-only', SESSION_BUCKET: b, DB: fakeD1(raw) } as never;
  // Each R2 call: list, get.
  for (const [name, bucket] of [
    ['list', { ...b, list: async () => { throw new Error('synthetic native failure'); } }],
    ['get', { ...b, get: async () => { throw new TypeError('synthetic native failure'); } }],
  ] as const) {
    const part = memoryBucket();
    putPart(part, G10, '2026-10-06', 1, row('2026-10-06T00:30:00.000Z', 'user', 1001, 10, '合成消息讨论缓存'));
    const wrapped = name === 'list' ? bucket : { ...part, get: bucket.get };
    clearRawCache();
    const run = await runDailyStatsJob({ ...(env as object), SESSION_BUCKET: wrapped } as never, NOW, () => {});
    assert.equal(run?.reason, 'r2_error', `a native error from R2 ${name}`);
  }
  // A program bug whose message names R2 or a bucket is not r2_error.
  const part = memoryBucket();
  putPart(part, G10, '2026-10-06', 1, row('2026-10-06T00:30:00.000Z', 'user', 1001, 10, '合成消息讨论缓存'));
  clearRawCache();
  const bug = await runDailyStatsJob({ ...(env as object), SESSION_BUCKET: part, DASHBOARD_PSEUDONYM_SECRET: 'synthetic-fixture-only', DB: fakeD1(raw) } as never, NOW, () => {});
  assert.notEqual(bug?.reason, 'r2_error');
  const logs: string[] = [];
  const thrower = await rollCloudSessions({ bucket: part, groups: [10], now: NOW, loadSpeakers: async () => { throw new RangeError('R2 bucket looked wrong'); }, sql: seenDb().sql }).catch((e: unknown) => e);
  assert.ok(thrower instanceof RangeError);
  assert.equal(failureReason(thrower), 'RangeError');
  assert.deepEqual(logs, []);
  clearRawCache();
});
