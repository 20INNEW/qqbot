import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fakeD1 } from './fake-d1.js';
import { nodeSql, type SqlDb, type SqlStatement, type SqlValue } from '../src/db/sql.js';
import { instantAt } from '../src/report-calendar.js';
import { METRICS_ZONE, eachDay, parseMetricQuery, type MetricRange } from '../src/admin-metrics/range.js';
import { SECTIONS } from '../src/admin-metrics/registry.js';
import { GUEST_CLEANUP_DAYS, LOGIN_CLEANUP_DAYS, USERS_METRICS_SQL, usersMetrics } from '../src/admin-metrics/users.js';
import { GUEST_COUNTER_RETENTION_DAYS } from '../src/web-agent/edge-quota.js';
import { LOGIN_COUNTER_RETENTION_DAYS } from '../src/accounts/login.js';

// #1088: admin user metrics. Fake rows only. The response is counts; planted ids, emails and QQ numbers must not leave it.
const HOST = 'site.example';
const NOW = Date.parse('2026-01-22T03:00:00.000Z'); // 14:00 on 22 Jan in Melbourne (AEDT)
const at = (day: string) => instantAt(day, '00:00', METRICS_ZONE);
const RANGE = 'section=users&from=2026-01-15&to=2026-01-20';

const PLANTED = [
  'acct-old', 'acct-mid', 'acct-neu', 'acct-gone', 'acct-drop', 'acct-later',
  'old-secret@example.org', '910000001', '910000002', '910000003', '910000004',
  'email-key-secret', 'ip-key-secret',
];

function database() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys=ON');
  for (const file of fs.readdirSync('gateway/migrations').filter(name => name.endsWith('.sql')).sort()) {
    raw.exec(fs.readFileSync(path.join('gateway/migrations', file), 'utf8'));
  }
  return raw;
}

function seed(raw: DatabaseSync) {
  const user = (id: string, day: string) => raw.prepare("INSERT INTO users(id, email, created_at, status) VALUES (?,?,?,'active')").run(id, `${id}@example.org`, at(day));
  user('acct-old', '2026-01-01');
  raw.prepare("UPDATE users SET email = ? WHERE id = ?").run('old-secret@example.org', 'acct-old');
  user('acct-mid', '2026-01-10');
  user('acct-neu', '2026-01-16');
  user('acct-later', '2026-01-21');
  const bind = (id: string, qq: number, status: 'bound' | 'unbound', bound: string, unbound: string | null) =>
    raw.prepare('INSERT INTO qq_bindings(user_id, qq_id, status, bound_at, unbound_at) VALUES (?,?,?,?,?)').run(id, qq, status, at(bound), unbound && at(unbound));
  bind('acct-old', 910000001, 'bound', '2026-01-02', null);
  bind('acct-neu', 910000002, 'bound', '2026-01-16', null);
  bind('acct-later', 910000003, 'bound', '2026-01-21', null);
  bind('acct-mid', 910000004, 'unbound', '2026-01-11', '2026-01-18');
  const day = (d: string, id: string) => raw.prepare('INSERT INTO account_days(day, user_id) VALUES (?,?)').run(d, id);
  for (const d of ['2026-01-10', '2026-01-14', '2026-01-15', '2026-01-16', '2026-01-21']) day(d, 'acct-old');
  day('2026-01-12', 'acct-mid');
  day('2026-01-17', 'acct-mid');
  day('2026-01-16', 'acct-neu');
  day('2026-01-21', 'acct-later');
  const event = (id: string, type: string, dayName: string) => raw.prepare('INSERT INTO account_events(user_id, type, at) VALUES (?,?,?)').run(id, type, at(dayName));
  event('acct-old', 'created', '2026-01-01');
  event('acct-old', 'bound', '2026-01-02');
  event('acct-gone', 'created', '2026-01-08');
  event('acct-gone', 'bound', '2026-01-08');
  event('acct-gone', 'deleted', '2026-01-12');
  event('acct-mid', 'created', '2026-01-10');
  event('acct-mid', 'bound', '2026-01-11');
  event('acct-mid', 'unbound', '2026-01-18');
  event('acct-neu', 'created', '2026-01-16');
  event('acct-neu', 'bound', '2026-01-16');
  event('acct-drop', 'created', '2026-01-16');
  event('acct-drop', 'deleted', '2026-01-19');
  event('acct-later', 'created', '2026-01-21');
  event('acct-later', 'bound', '2026-01-21');
  const guest = (d: string, scope: string, key: string, count: number) => raw.prepare('INSERT INTO rate_counters(namespace, subject, window, count, meta, expires_at) VALUES (?,?,?,?,NULL,?)').run(`web_guest:${scope}`, key, d, count, NOW + 30 * 86_400_000);
  guest('2026-01-10', 'global', '-', 10);
  guest('2026-01-12', 'global', '-', 200);
  guest('2026-01-16', 'global', '-', 50);
  guest('2026-01-18', 'global', '-', 200);
  guest('2026-01-21', 'global', '-', 9);
  guest('2026-01-16', 'ip', 'ip-key-secret', 99);
  const login = (d: string, scope: string, key: string, count: number) => raw.prepare('INSERT INTO rate_counters(namespace, subject, window, count, meta, expires_at) VALUES (?,?,?,?,NULL,?)').run(`login:${scope}`, key, d, count, NOW + 30 * 86_400_000);
  login('2026-01-11', 'global', '-', 7);
  login('2026-01-16', 'global', '-', 4);
  login('2026-01-16', 'email', 'email-key-secret', 4);
}

function rangeOf(query: string, now = NOW): MetricRange {
  const parsed = parseMetricQuery(new URLSearchParams(query), now);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.range;
}

function counted(value: number, previous: number) {
  return { value, previous, delta: value - previous, ratio: previous === 0 ? null : value / previous };
}

function assertCountsOnly(body: unknown) {
  const text = JSON.stringify(body);
  for (const secret of PLANTED) assert.equal(text.includes(secret), false, secret);
  assert.equal(text.includes('@'), false);
  const keys: string[] = [];
  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) { keys.push(key); walk(child); }
  };
  walk(body);
  for (const key of keys) assert.doesNotMatch(key, /user|email|qq|token/i, key);
}

test('range: Melbourne days, previous window, and the rejections', () => {
  const parsed = parseMetricQuery(new URLSearchParams(RANGE), NOW);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.section, 'users');
  assert.equal(parsed.range.from, '2026-01-15');
  assert.equal(parsed.range.to, '2026-01-20');
  assert.equal(parsed.range.previousFrom, '2026-01-09');
  assert.equal(parsed.range.previousTo, '2026-01-14');
  assert.equal(parsed.range.previous.end, parsed.range.current.start);
  assert.equal(parsed.range.now, NOW);
  assert.ok(parsed.range.current.start < parsed.range.current.end);
  // 15 Jan 00:00 Melbourne is the previous afternoon in UTC (AEDT, UTC+11).
  assert.equal(parsed.range.current.start, '2026-01-14T13:00:00.000Z');
  assert.deepEqual(eachDay('2026-01-15', '2026-01-20'), ['2026-01-15', '2026-01-16', '2026-01-17', '2026-01-18', '2026-01-19', '2026-01-20']);

  const one = parseMetricQuery(new URLSearchParams('section=users&from=2026-01-01&to=2026-01-01'), NOW);
  assert.equal(one.ok, true);
  if (one.ok) {
    assert.equal(one.range.previousFrom, '2025-12-31');
    assert.equal(one.range.previousTo, '2025-12-31');
  }
  const year = parseMetricQuery(new URLSearchParams('section=users&from=2025-01-22&to=2026-01-22'), NOW);
  assert.equal(year.ok, true, '366 inclusive days is allowed');
  const rejects: Array<[string, string]> = [
    ['section=users&from=2026-01-15', '缺少 from 或 to'],
    ['section=users&from=2026-13-01&to=2026-01-20', '日期应为 YYYY-MM-DD'],
    ['section=users&from=2026-02-31&to=2026-03-01', '日期应为 YYYY-MM-DD'],
    ['section=users&from=2026-01-20&to=2026-01-15', 'from 晚于 to'],
    ['section=users&from=2024-01-01&to=2026-01-22', '区间最长 366 天'],
    ['from=2026-01-15&to=2026-01-20', '缺少 section'],
  ];
  for (const [query, error] of rejects) {
    const bad = parseMetricQuery(new URLSearchParams(query), NOW);
    assert.deepEqual(bad, { ok: false, error }, query);
  }
});

test('users metrics: period counts, snapshots, guest cap, login sends, empty range', async () => {
  const raw = database();
  seed(raw);
  const sql = nodeSql(raw);
  const body = await usersMetrics(sql, rangeOf(RANGE), 200);
  assert.deepEqual(body.newAccounts, counted(2, 1));
  assert.deepEqual(body.deleted, counted(1, 1));
  assert.deepEqual(body.activeAccounts, counted(3, 2));
  // End of 20 Jan: old and neu still bound. later binds on 21 Jan, mid already unbound.
  assert.deepEqual(body.bindings.bound, counted(2, 2));
  assert.deepEqual(body.bindings.accounts, counted(3, 2));
  assert.equal(body.bindings.rate.value, 2 / 3);
  assert.equal(body.bindings.rate.previous, 1);
  assert.equal(body.bindings.rate.delta, 2 / 3 - 1);
  assert.equal(body.bindings.rate.ratio, 2 / 3);
  assert.deepEqual(body.guest.questions, counted(250, 210));
  assert.deepEqual(body.guest.capHits, counted(1, 1));
  assert.equal(body.guest.limit, 200);
  assert.equal(body.guest.calendar, 'Asia/Shanghai');
  assert.equal(body.guest.cleanupDays, 8);
  assert.deepEqual(body.guest.days.find(day => day.day === '2026-01-16'), { day: '2026-01-16', questions: 50, capped: false });
  assert.deepEqual(body.guest.days.find(day => day.day === '2026-01-18'), { day: '2026-01-18', questions: 200, capped: true });
  assert.deepEqual(body.guest.days.find(day => day.day === '2026-01-15'), { day: '2026-01-15', questions: 0, capped: false });
  assert.equal(body.guest.days.length, 6);
  assert.deepEqual(body.login.sends, counted(4, 7));
  assert.equal(body.login.calendar, 'UTC');
  assert.equal(body.login.cleanupDays, 2);
  assert.deepEqual(body.login.days.find(day => day.day === '2026-01-16'), { day: '2026-01-16', sends: 4 });
  assert.deepEqual(body.login.days.find(day => day.day === '2026-01-15'), { day: '2026-01-15', sends: 0 });
  assertCountsOnly(body);

  const tighter = await usersMetrics(sql, rangeOf(RANGE), 50);
  assert.deepEqual(tighter.guest.capHits, counted(2, 1));
  assert.equal(tighter.guest.days.find(day => day.day === '2026-01-16')?.capped, true);
  const off = await usersMetrics(sql, rangeOf(RANGE), 0);
  assert.deepEqual(off.guest.capHits, counted(0, 0));
  assert.equal(off.guest.days.every(day => !day.capped), true);

  // 5 Jan is before the other accounts exist. Both windows are empty counts; the stock is the one account still bound.
  const early = await usersMetrics(sql, rangeOf('section=users&from=2026-01-05&to=2026-01-05'), 200);
  assert.deepEqual(early.newAccounts, counted(0, 0));
  assert.deepEqual(early.activeAccounts, counted(0, 0));
  assert.deepEqual(early.bindings.bound, counted(1, 1));
  assert.deepEqual(early.bindings.accounts, counted(1, 1));
  assert.equal(early.bindings.rate.value, 1);
  assert.equal(early.bindings.rate.delta, 0);

  const empty = await usersMetrics(nodeSql(database()), rangeOf(RANGE), 200);
  assert.deepEqual(empty.newAccounts, counted(0, 0));
  assert.deepEqual(empty.activeAccounts, counted(0, 0));
  assert.deepEqual(empty.deleted, counted(0, 0));
  assert.deepEqual(empty.bindings.bound, counted(0, 0));
  assert.deepEqual(empty.bindings.accounts, counted(0, 0));
  assert.deepEqual(empty.bindings.rate, { value: null, previous: null, delta: null, ratio: null });
  assert.deepEqual(empty.guest.questions, counted(0, 0));
  assert.deepEqual(empty.guest.capHits, counted(0, 0));
  assert.deepEqual(empty.login.sends, counted(0, 0));
  assert.equal(empty.guest.days.length, 6);
  assert.ok(empty.guest.days.every(day => day.questions === 0 && !day.capped));
  assert.ok(empty.login.days.every(day => day.sends === 0));
  assertCountsOnly(empty);
});

test('query plans: every users statement is a read and uses an index (#1088)', async () => {
  const raw = database();
  seed(raw);
  const plans = new Map<string, string[]>();
  const ran: string[] = [];
  const explain = (text: string, values: SqlValue[]) =>
    (raw.prepare(`EXPLAIN QUERY PLAN ${text}`).all(...(values as never[])) as { detail: string }[]).map(row => row.detail);
  const wrap = (inner: SqlStatement, text: string, values: SqlValue[] = []): SqlStatement => ({
    bind: (...bound) => wrap(inner.bind(...bound), text, bound),
    first: async () => { ran.push(text); if (!plans.has(text)) plans.set(text, explain(text, values)); return inner.first(); },
    all: async () => { ran.push(text); if (!plans.has(text)) plans.set(text, explain(text, values)); return inner.all(); },
    run: async () => { throw new Error('users metrics must not write'); },
  });
  const sql: SqlDb = {
    prepare: text => wrap(nodeSql(raw).prepare(text), text),
    batch: async () => { throw new Error('users metrics must not batch'); },
  };
  await usersMetrics(sql, rangeOf(RANGE), 200);
  assert.deepEqual([...ran].sort(), Object.values(USERS_METRICS_SQL).sort());
  for (const text of ran) assert.match(text, /^\s*SELECT\b/i, text);
  for (const [text, steps] of plans) {
    assert.ok(steps.length > 0, text);
    for (const step of steps) assert.doesNotMatch(step, /\bSCAN\b/, `${text}\n${step}`);
  }
  const joined = [...plans.values()].flat().join('\n');
  assert.match(joined, /account_events_type_at/);
  assert.match(joined, /account_events_user/);
  assert.match(joined, /users_created/);
  assert.match(joined, /qq_bindings_live_user/);
  assert.match(joined, /account_days/);
  assert.match(joined, /rate_counters/);
});

test('cleanup windows stay the numbers the writers delete', () => {
  assert.equal(GUEST_CLEANUP_DAYS, GUEST_COUNTER_RETENTION_DAYS);
  assert.equal(LOGIN_CLEANUP_DAYS, LOGIN_COUNTER_RETENTION_DAYS);
  assert.equal(GUEST_CLEANUP_DAYS, 8);
  assert.equal(LOGIN_CLEANUP_DAYS, 2);
  assert.equal(SECTIONS.users?.accounts, true);
  assert.equal(Object.hasOwn(SECTIONS, 'qa'), true);
  assert.equal(Object.hasOwn(SECTIONS, 'ops'), false);
  assert.equal(Object.hasOwn(SECTIONS, 'constructor'), false);
  assert.equal(Object.hasOwn(SECTIONS, 'toString'), false);
});

test('edge: /api/admin/metrics?section=users is admin-only, counted, and not proxied', async () => {
  const { default: worker } = await import('../gateway/worker/index.js');
  const raw = database();
  seed(raw);
  const adminToken = 'c'.repeat(64);
  raw.prepare('INSERT INTO admin_sessions(token_hash, expires_at) VALUES (?, ?)').run(createHash('sha256').update(adminToken).digest('hex'), '2099-01-01T00:00:00.000Z');
  const env: Record<string, unknown> = {
    DB: fakeD1(raw), ALLOWED_HOSTS: HOST, ACCOUNTS_AT_EDGE: '1', GATEWAY_KEY: 'k',
    UPSTREAM_ORIGIN: 'https://origin.example', EDGE_ROUTES: 'admin-session,admin-metrics', WEB_AGENT_GUEST_DAILY: '200',
  };
  const upstream: string[] = [];
  const realFetch = globalThis.fetch;
  const realNow = Date.now;
  globalThis.fetch = (async (input: RequestInfo | URL) => { upstream.push(String(input)); return new Response('origin', { status: 599 }); }) as typeof fetch;
  Date.now = () => NOW;
  const call = (method: string, cookie?: string, e = env, query = RANGE, headers: Record<string, string> = {}) => worker.fetch(new Request(`https://${HOST}/api/admin/metrics?${query}`, {
    method, headers: { ...(cookie ? { cookie } : {}), ...headers },
  }), e, { waitUntil() {} });
  try {
    const ok = await call('GET', `qb_dash=${adminToken}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    const body = await ok.json();
    const range = rangeOf(RANGE);
    assert.deepEqual(body, {
      section: 'users', zone: METRICS_ZONE, from: range.from, to: range.to,
      previous: { from: range.previousFrom, to: range.previousTo },
      asOf: new Date(NOW).toISOString(),
      ...await usersMetrics(nodeSql(raw), range, 200),
    });
    assertCountsOnly(body);
    assert.equal((await call('HEAD', `qb_dash=${adminToken}`)).status, 200);
    assert.equal((await call('GET')).status, 401);
    assert.equal((await call('GET', 'qb_dash=' + 'd'.repeat(64))).status, 401);
    assert.equal((await call('PUT', `qb_dash=${adminToken}`)).status, 405);
    const cross = await call('POST', `qb_dash=${adminToken}`, env, RANGE, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
    assert.equal(cross.status, 403);
    const posted = await call('POST', `qb_dash=${adminToken}`, env, RANGE, { origin: `https://${HOST}`, 'sec-fetch-site': 'same-origin' });
    assert.equal(posted.status, 405);
    assert.equal((await call('GET', `qb_dash=${adminToken}`, env, 'section=traffic&from=2026-01-15&to=2026-01-20')).status, 400);
    assert.equal((await call('GET', `qb_dash=${adminToken}`, env, 'section=constructor&from=2026-01-15&to=2026-01-20')).status, 400);
    assert.equal((await call('GET', `qb_dash=${adminToken}`, env, 'section=users')).status, 400);
    assert.equal((await call('GET', `qb_dash=${adminToken}`, env, 'section=users&from=2026-02-31&to=2026-03-01')).status, 400);
    assert.equal((await call('GET', `qb_dash=${adminToken}`, env, 'section=users&from=2024-01-01&to=2026-01-22')).status, 400);
    const stillOn = await call('GET', `qb_dash=${adminToken}`, { ...env, ACCOUNTS_AT_EDGE: undefined });
    assert.equal(stillOn.status, 200);

    const low = await call('GET', `qb_dash=${adminToken}`, { ...env, WEB_AGENT_GUEST_DAILY: '50' });
    assert.equal(low.status, 200);
    const lowBody = await low.json() as { guest: { limit: number; capHits: { value: number } }; timezone: string };
    assert.equal(lowBody.guest.limit, 50);
    assert.equal(lowBody.guest.capHits.value, 2);
    assert.equal(lowBody.timezone, 'Australia/Melbourne');

    raw.exec('DROP TABLE account_events');
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...args: unknown[]) => { errors.push(args[0]); };
    try {
      const failed = await call('GET', `qb_dash=${adminToken}`);
      assert.equal(failed.status, 503);
      assert.deepEqual(await failed.json(), { error: '统计暂不可用', code: 'ADMIN_METRICS_FAILED' });
    } finally { console.error = log; }
    assert.deepEqual(errors, [{ event: 'admin_metrics_failed', section: 'users', reason: 'Error' }]);
    assert.equal(JSON.stringify(errors).includes('acct-'), false);

    assert.deepEqual(upstream, []);
  } finally { globalThis.fetch = realFetch; Date.now = realNow; }
});
