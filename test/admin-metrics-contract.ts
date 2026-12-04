import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fakeD1 } from './fake-d1.js';
import { handleAdminMetrics } from '../gateway/worker/admin-metrics-route.js';
import { handleAdminAnalytics } from '../gateway/worker/admin-analytics-route.js';
import { handleAdminUsage } from '../gateway/worker/admin-usage-route.js';
import { nodeSql } from '../src/db/sql.js';
import { instantAt } from '../src/report-calendar.js';
import { METRICS_ZONE } from '../src/admin-metrics/range.js';
import { snapshotFromSummary, summarize, type Row } from '../src/analytics/umami-summary.js';
import { upsertSnapshot } from '../src/analytics/snapshot.js';

// #1215: the admin cards read what the real Worker handlers send. The bodies below come from the handler code over an
// in-memory database with invented rows and are pinned in test/fixtures/admin-metrics-real.json, which
// dashboard-ui/test/admin-metrics-contract.test.ts feeds to the dashboard's own validators. Root CI must not import
// dashboard-ui, so the two halves meet at that file. Refresh it with UPDATE_FIXTURES=1.
const HOST = 'site.example';
const NOW = Date.parse('2026-10-23T01:02:03.000Z');
const FROM = '2026-10-20';
const TO = '2026-10-21';
const token = 'e'.repeat(64);
const at = (day: string, hhmm: string) => instantAt(day, hhmm, METRICS_ZONE);

function database() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys=ON');
  for (const file of fs.readdirSync('gateway/migrations').filter(name => name.endsWith('.sql')).sort()) {
    raw.exec(fs.readFileSync(path.join('gateway/migrations', file), 'utf8'));
  }
  raw.prepare('INSERT INTO admin_sessions(token_hash, expires_at) VALUES (?, ?)').run(createHash('sha256').update(token).digest('hex'), '2099-01-01T00:00:00.000Z');
  return raw;
}

const row = (visitor: string, name: string, props: Row['props'] = {}, extra: Partial<Row> = {}): Row => ({
  at: 1, sessionId: `sess-${visitor}`, visitor, account: false, view: false, name, path: '', query: '', referrer: '', props, ...extra,
});
const view = (visitor: string, pathName: string, referrer = '') => row(visitor, '', {}, { view: true, path: pathName, referrer });

async function seed(raw: DatabaseSync) {
  const insert = (sql: string, ...values: (string | number | null)[]) => raw.prepare(sql).run(...values);
  // group turns, web turns, alerts
  const turn = (id: string, stamp: string, status: string, failure: string | null, fallback: number, ms: number) => insert(
    `INSERT INTO group_agent_turns(grp, turn_id, at, day, status, failure, stopped, document, provider, model, fallback, attempts, skipped, tools, tool_calls, input_tokens, output_tokens, ms, delivery, r2_key)
     VALUES ('grp-label', ?, ?, ?, ?, ?, NULL, 0, NULL, NULL, ?, '[]', '[]', '{}', 2, 0, 0, ?, NULL, NULL)`, id, stamp, stamp.slice(0, 10), status, failure, fallback, ms);
  turn('gturn0001', at(FROM, '10:00'), 'ok', null, 1, 40);
  turn('gturn0002', at(FROM, '11:00'), 'failed', 'rate_limit', 0, 5);
  turn('gturn0003', at(TO, '10:00'), 'dropped', 'queue_full', 0, 5);
  turn('gturn0004', at(TO, '11:00'), 'refused', null, 0, 5);
  turn('gturn0005', at('2026-10-18', '10:00'), 'ok', null, 0, 80);
  insert('INSERT INTO refusal_hits(group_id, message_id, user_id, at) VALUES (1, ?, 2, ?)', 'm1', at(FROM, '10:00'));
  insert(`INSERT INTO web_agent_turns(id, at, day, status, viewer, target, model, input_tokens, output_tokens, tool_calls, retrieved, ms, r2_key)
    VALUES ('webturn01', ?, ?, 'failed', 'guest', 'web', NULL, 1, 0, 0, 0, 9, 'r2-webturn01')`, at(FROM, '12:00'), FROM);
  insert(`INSERT INTO kv_state(namespace, key, value, updated_at)
    VALUES
      ('group_alert_state', 'g-one', json_object('ingest_failures', 4, 'ingest_alerted_at', 1700000000000, 'mention_alerted_at', NULL, 'updated_at', 1700000000000), '2026-10-22T00:00:00.000Z'),
      ('group_alert_state', 'g-two', json_object('ingest_failures', 1, 'ingest_alerted_at', NULL, 'mention_alerted_at', 1700000000001, 'updated_at', 1700000000001), '2026-10-22T00:00:00.001Z')`);
  // accounts and crawlers
  insert("INSERT INTO users(id, email, created_at, status) VALUES ('acct-a', 'a@example.org', ?, 'active')", at(FROM, '09:00'));
  insert('INSERT INTO account_days(day, user_id) VALUES (?, ?)', TO, 'acct-a');
  insert("INSERT INTO crawler_daily VALUES (?, 'Googlebot', 'qa', '2xx', 3), (?, 'Googlebot', 'qa', '4xx', 1)", FROM, FROM);
  // reports and mail
  insert(`INSERT INTO cloud_report_runs (window_key, kind, from_day, to_day, group_id, status, reason, published, updated_at)
    VALUES ('daily-a', 'daily', ?, ?, 1001, 'failed', 'no_public_sources', 0, ?), ('daily-b', 'daily', ?, ?, 1001, 'review_accepted', NULL, 1, ?)`,
  FROM, FROM, at(FROM, '10:00'), TO, TO, at(TO, '10:00'));
  insert("INSERT INTO users(id, email, created_at, status) VALUES ('acct-b', 'b@example.org', ?, 'active')", at(FROM, '09:00'));
  insert("INSERT INTO mail_issues (kind, issue, status, created_at) VALUES ('weekly', '2026-W43', 'done', ?)", at(FROM, '10:00'));
  insert("INSERT INTO mail_deliveries (kind, issue, user_id, status, at) VALUES ('weekly', '2026-W43', 'acct-a', 'sent', ?), ('weekly', '2026-W43', 'acct-b', 'failed', ?)", at(FROM, '10:00'), at(FROM, '10:00'));
  // nightly snapshot: one day with a QQ-sourced visit, a login page view and a question
  const summary = summarize([
    view('s:a', '/entries', 'https://www.google.com/'),
    view('s:b', '/', 'https://qm.qq.com/'),
    view('s:c', '/login'),
    row('s:a', '提问', { q: '怎么投简历', retrieved: 2 }),
  ], { period: 'day', from: TO, to: TO });
  await upsertSnapshot(nodeSql(raw), snapshotFromSummary(summary, { writtenAt: '2026-10-22T00:00:00Z', note: 'fixture' }));
}

export async function bodies() {
  const raw = database();
  await seed(raw);
  const env = { DB: fakeD1(raw), ALLOWED_HOSTS: HOST, ACCOUNTS_AT_EDGE: '1', EDGE_ROUTES: 'admin-session,admin-metrics' };
  const get = async (route: (r: Request, e: typeof env, n: () => number) => Promise<Response>, target: string) => {
    const res = await route(new Request(`https://${HOST}${target}`, { headers: { cookie: `qb_dash=${token}` } }), env, () => NOW);
    assert.equal(res.status, 200, target);
    return res.json() as Promise<any>;
  };
  const metrics = (section: string) => get(handleAdminMetrics, `/api/admin/metrics?section=${section}&from=${FROM}&to=${TO}`);
  return {
    users: await metrics('users'), group: await metrics('group'), health: await metrics('health'), ops: await metrics('ops'),
    snapshot: await get(handleAdminAnalytics, `/api/admin/analytics-snapshot?from=${FROM}&to=${TO}`),
    emptySnapshot: await get(handleAdminAnalytics, '/api/admin/analytics-snapshot?from=2026-09-01&to=2026-09-02'),
    usage: await get(handleAdminUsage, `/api/usage-stats?from=${FROM}&to=${TO}`),
  };
}


const FIXTURE = 'test/fixtures/admin-metrics-real.json';

test('the Worker bodies are the ones the dashboard fixture pins', async () => {
  const actual = await bodies();
  if (process.env.UPDATE_FIXTURES === '1') fs.writeFileSync(FIXTURE, `${JSON.stringify(actual, null, 2)}\n`);
  assert.deepEqual(actual, JSON.parse(fs.readFileSync(FIXTURE, 'utf8')), 'run UPDATE_FIXTURES=1 npx tsx --test test/admin-metrics-contract.ts, then check the dashboard test');
  assert.doesNotMatch(JSON.stringify(actual), /@|acct-|grp-label/);
});
