import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fakeD1 } from './fake-d1.js';
import worker from '../gateway/worker/index.js';
import { handleAdminMetrics } from '../gateway/worker/admin-metrics-route.js';
import { routeMode, routeModeForPath } from '../gateway/worker/route-table.js';
import { nodeSql, type SqlDb, type SqlStatement, type SqlValue } from '../src/db/sql.js';
import * as content from '../gateway/worker/admin-metrics-content.js';
import * as ops from '../gateway/worker/admin-metrics-ops.js';
import { MAX_DAYS, instantAt, parseMetricsQuery } from '../gateway/worker/admin-metrics-period.js';

// #1089: content, review, report and mail counts. Fake rows only. The response is counts.
const HOST = 'site.example';
const NOW = Date.parse('2026-10-20T01:00:00.000Z');
const FROM = '2026-10-06';
const TO = '2026-10-12';
const OLD = '2026-01-01T00:00:00.000Z';
const GROUP = 424242424;
const HEX = 'ab'.repeat(32);
const HEX2 = 'cd'.repeat(32);

const params = (section: string, from = FROM, to = TO) => new URLSearchParams({ section, from, to });
const rangeOf = (section: string) => {
  const range = parseMetricsQuery(params(section), NOW);
  assert.equal('error' in range, false);
  return range as Exclude<ReturnType<typeof parseMetricsQuery>, { error: string }>;
};

function database() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys=ON');
  for (const file of fs.readdirSync('gateway/migrations').filter((name) => name.endsWith('.sql')).sort()) {
    raw.exec(fs.readFileSync(path.join('gateway/migrations', file), 'utf8'));
  }
  return raw;
}

function load(raw: DatabaseSync) {
  const range = rangeOf('content');
  const cur = range.start;
  const prev = range.previousStart;
  const entry = (id: string, status: string, featured: number, at: string) => raw.prepare(
    `INSERT INTO entries (id, title, conclusion, points, type, as_of, status, featured, created_at, updated_at)
     VALUES (?, '示例标题', '示例结论', '[]', 'method', '2026-10-01', ?, ?, ?, ?)`).run(id, status, featured, at, at);
  entry('entry-secret-a', 'published', 1, cur);
  entry('entry-secret-b', 'published', 0, cur);
  entry('entry-secret-c', 'draft', 0, prev);
  entry('entry-secret-d', 'published', 1, OLD);
  entry('entry-secret-e', 'hidden', 0, OLD);
  const knowledge = (id: string, at: string) => raw.prepare(
    `INSERT INTO public_knowledge (id, created_at, kind, topic, summary, confidence, source_ids)
     VALUES (?, ?, 'qa', 'topic', '摘要', 'high', '[]')`).run(id, at);
  knowledge('k-cur', cur);
  knowledge('k-prev-1', prev);
  knowledge('k-prev-2', prev);
  knowledge('k-old', OLD);
  const qa = (id: string, day: string) => raw.prepare(
    `INSERT INTO public_qa (id, question, answer, asked_on, visitor) VALUES (?, 'QUESTION_TEXT_SHOULD_NOT_LEAK', '答案', ?, 0)`).run(id, day);
  qa('qa-metric-1', FROM);
  qa('qa-metric-2', TO);
  qa('qa-metric-3', '2026-10-05');
  qa('qa-metric-4', '2026-09-01');
  const interview = (id: string, state: string, at: string) => raw.prepare(
    `INSERT INTO interview_submissions (id, request, scope, owner, raw, state, reason, created)
     VALUES (?, ?, 'scope', 1001, '{}', ?, 'ok', ?)`).run(id, `req-${id}`, state, Date.parse(at));
  interview('iv-cur-1', 'pending', cur);
  interview('iv-cur-2', 'pending', cur);
  interview('iv-cur-3', 'published', cur);
  interview('iv-prev', 'pending', prev);
  interview('iv-old', 'withdrawn', OLD);
  const topic = (id: string, position: number, at: string) => raw.prepare(
    `INSERT INTO topic_nodes (id, name, position, created_at, updated_at) VALUES (?, '文件夹', ?, ?, ?)`).run(id, position, at, at);
  topic('folder-a', 0, cur);
  topic('folder-b', 1, cur);
  topic('folder-c', 2, OLD);
  const assign = (id: string, status: string, at: string) => raw.prepare(
    `INSERT INTO topic_labels (kind, content_id, topic_id, tags, status, source, model, confidence, locked, updated_at)
     VALUES ('qa', ?, 'folder-a', '[]', ?, 'model', 'model-a', 0.5, 0, ?)`).run(id, status, at);
  assign('as-cur-1', 'applied', cur);
  assign('as-cur-2', 'pending', cur);
  assign('as-prev', 'applied', prev);
  assign('as-old', 'pending', OLD);
  const pending = (id: string, at: string) => raw.prepare(
    `UPDATE entries SET pending_payload = '{}', pending_summary = '待确认', pending_at = ? WHERE id = ?`).run(at, id);
  pending('entry-secret-a', cur);
  pending('entry-secret-b', cur);
  pending('entry-secret-d', OLD);
  raw.prepare(`UPDATE entries SET nomination_reason = '原因', nominated_at = ? WHERE id = 'entry-secret-a'`).run(cur);
  raw.prepare(`UPDATE entries SET nomination_reason = '原因', nominated_at = ? WHERE id = 'entry-secret-c'`).run(prev);
  raw.prepare(`UPDATE entries SET nomination_reason = '原因', nominated_at = ?, nomination_decision = 'confirmed', nomination_decided_at = ? WHERE id = 'entry-secret-b'`).run(cur, cur);
  raw.prepare(`INSERT INTO review_candidates (kind, id, payload, approved) VALUES ('message', 'cand-1', '{"text":"SECRET_PAYLOAD"}', 0)`).run();
  raw.prepare(`INSERT INTO review_candidates (kind, id, payload, approved) VALUES ('message', 'cand-2', '{}', 0)`).run();
  raw.prepare(`INSERT INTO review_candidates (kind, id, payload, approved) VALUES ('knowledge', 'cand-3', '{}', 1)`).run();
  const failure = (hash: string, at: string | null) => raw.prepare(
    `INSERT INTO dashboard_review_decisions (hash, unit_id, policy, invalid_attempts, last_failed_at, quarantined_at)
     VALUES (?, 'unit-secret', 'policy', 3, ?, ?)`).run(hash, at ?? OLD, at);
  failure('11'.repeat(32), cur);
  failure('22'.repeat(32), cur);
  failure('33'.repeat(32), prev);
  failure('44'.repeat(32), null);
  const run = (key: string, kind: string, day: string, status: string, reason: string | null, published: number) => raw.prepare(
    `INSERT INTO cloud_report_runs (window_key, kind, from_day, to_day, group_id, status, reason, published, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(key, kind, day, day, GROUP, status, reason, published, cur);
  run('daily-2026-10-06', 'daily', '2026-10-06', 'failed', 'no_public_sources', 0);
  run('daily-2026-10-07', 'daily', '2026-10-07', 'review_pending', null, 1);
  run('weekly-2026-10-06-2026-10-12', 'weekly', '2026-10-06', 'generating', null, 0);
  run('daily-2026-10-01', 'daily', '2026-10-01', 'failed', 'no_recommendations', 0);
  run('daily-2026-09-01', 'daily', '2026-09-01', 'failed', 'no_public_sources', 1);
  const delivery = (key: string, state: string, at: string, hash: string) => raw.prepare(
    `UPDATE cloud_report_runs
     SET delivery_report_id = ?, delivery_id = ?, delivery_payload_hash = ?, delivery_state = ?, delivery_attempts = 1, delivery_updated_at = ?
     WHERE window_key = ?`).run(hash, `del-${key}`, HEX, state, at, key);
  delivery('daily-2026-10-06', 'sent', cur, HEX);
  delivery('daily-2026-10-07', 'failed', cur, HEX2);
  delivery('weekly-2026-10-06-2026-10-12', 'sending', cur, HEX);
  delivery('daily-2026-10-01', 'sent', prev, HEX);
  delivery('daily-2026-09-01', 'sent', OLD, HEX2);
  const user = (id: string, email: string) => raw.prepare(
    `INSERT INTO users (id, email, created_at, status) VALUES (?, ?, ?, 'active')`).run(id, email, OLD);
  user('user-metrics-1', 'metrics-user@example.org');
  user('user-metrics-2', 'metrics-two@example.org');
  user('user-metrics-3', 'metrics-three@example.org');
  user('user-metrics-4', 'metrics-four@example.org');
  const sub = (id: string, kind: string, enabled: number, at: string) => raw.prepare(
    `INSERT INTO mail_subscriptions (user_id, kind, enabled, updated_at) VALUES (?, ?, ?, ?)`).run(id, kind, enabled, at);
  sub('user-metrics-1', 'weekly', 1, cur);
  sub('user-metrics-2', 'weekly', 1, prev);
  sub('user-metrics-3', 'release', 1, OLD);
  sub('user-metrics-4', 'weekly', 0, cur);
  raw.prepare(`INSERT INTO mail_issues (kind, issue, status, created_at) VALUES ('weekly', '2026-W41', 'done', ?)`).run(cur);
  raw.prepare(`INSERT INTO mail_issues (kind, issue, status, created_at) VALUES ('weekly', '2026-W40', 'done', ?)`).run(prev);
  const mail = (issue: string, id: string, status: string, at: string) => raw.prepare(
    `INSERT INTO mail_deliveries (kind, issue, user_id, status, at) VALUES ('weekly', ?, ?, ?, ?)`).run(issue, id, status, at);
  mail('2026-W41', 'user-metrics-1', 'sent', cur);
  mail('2026-W41', 'user-metrics-2', 'sent', cur);
  mail('2026-W41', 'user-metrics-3', 'sent', cur);
  mail('2026-W41', 'user-metrics-4', 'failed', cur);
  mail('2026-W40', 'user-metrics-1', 'sent', prev);
  return range;
}

test('metrics window: Melbourne days, the previous window, and a 366 day cap', () => {
  const range = rangeOf('content');
  assert.equal(range.from, FROM);
  assert.equal(range.to, TO);
  assert.deepEqual({ from: range.previousFrom, to: range.previousTo }, { from: '2026-09-29', to: '2026-10-05' });
  assert.equal(range.days, 7);
  assert.equal(range.asOf, '2026-10-20T01:00:00.000Z');
  assert.equal(range.start, instantAt(FROM, '00:00'));
  assert.equal(range.end, instantAt('2026-10-13', '00:00'));
  assert.ok(range.start < range.end);
  assert.equal(range.previousEnd, range.start);
  // DST starts on 2026-10-04: the 3rd is UTC+10, the 5th is UTC+11.
  const dst = parseMetricsQuery(params('ops', '2026-10-03', '2026-10-04'), NOW) as { start: string; end: string };
  assert.equal(dst.start, '2026-10-02T14:00:00.000Z');
  assert.equal(dst.end, '2026-10-04T13:00:00.000Z');
  assert.equal(parseMetricsQuery(params('content', '2026-02-31', TO), NOW).error, '日期无效');
  assert.equal(parseMetricsQuery(params('content', TO, FROM), NOW).error, '日期无效');
  assert.equal(parseMetricsQuery(new URLSearchParams({ section: 'content', to: TO }), NOW).error, '日期无效');
  assert.equal(parseMetricsQuery(params('Content'), NOW).error, '未知的 section');
  assert.equal(parseMetricsQuery(params('content', '2024-01-01', '2024-12-31'), NOW).error, undefined);
  assert.equal(parseMetricsQuery(params('content', '2024-01-01', '2025-01-01'), NOW).error, '区间过长');
  assert.equal(MAX_DAYS, 366);
});

test('content and ops: every count and its previous window, including an empty database', async () => {
  const raw = database();
  const range = load(raw);
  const sql = nodeSql(raw);
  const contentBody = await content.readContentMetrics(sql, range);
  const opsBody = await ops.readOpsMetrics(sql, rangeOf('ops'));
  assert.deepEqual(contentBody.content.entries, {
    total: 5, byStatus: { draft: 1, published: 3, hidden: 1 }, featured: 2,
    added: 2, previousAdded: 1, delta: 1, featuredAdded: 1, previousFeaturedAdded: 0, featuredDelta: 1,
  });
  assert.deepEqual(contentBody.content.knowledge, { total: 4, added: 1, previousAdded: 2, delta: -1 });
  assert.deepEqual(contentBody.content.qa, { total: 4, added: 2, previousAdded: 1, delta: 1 });
  assert.deepEqual(contentBody.content.interviews, {
    total: 5, byState: { pending: 3, published: 1, hidden: 0, withdrawn: 1 }, added: 3, previousAdded: 1, delta: 2,
  });
  assert.deepEqual(contentBody.content.topics, { total: 3, added: 2, previousAdded: 0, delta: 2 });
  assert.deepEqual(contentBody.content.assignments, {
    total: 4, byStatus: { applied: 2, pending: 2 }, added: 2, previousAdded: 1, delta: 1,
  });
  assert.deepEqual(contentBody.review, {
    entryPending: { count: 3, added: 2, previousAdded: 0, delta: 2 },
    nominationsOpen: { count: 2, added: 2, previousAdded: 1, delta: 1 },
    interviewsPending: { count: 3, added: 2, previousAdded: 1, delta: 1 },
    reviewCandidates: { count: 2, added: null, previousAdded: null, delta: null },
    quarantined: { count: 3, added: 2, previousAdded: 1, delta: 1 },
  });
  assert.deepEqual(opsBody.reports.runs, {
    total: 3, published: 1, previousTotal: 1, previousPublished: 0, delta: 2, publishedDelta: 1,
    byStatus: { failed: 1, review_pending: 1, generating: 1 },
    byReason: { no_public_sources: 1, '': 2 },
  });
  assert.deepEqual(opsBody.reports.deliveries, {
    byState: { sending: 1, sent: 1, failed: 1, unknown: 0 }, successRate: 0.5,
    previousByState: { sending: 0, sent: 1, failed: 0, unknown: 0 }, previousSuccessRate: 1, delta: -0.5,
  });
  assert.deepEqual(opsBody.mail.subscribers, {
    enabled: 3, byKind: { weekly: 2, release: 1 }, updated: 2, previousUpdated: 1, delta: 1,
  });
  assert.deepEqual(opsBody.mail.deliveries, {
    byStatus: { sending: 0, sent: 3, failed: 1 }, successRate: 0.75,
    previousByStatus: { sending: 0, sent: 1, failed: 0 }, previousSuccessRate: 1, delta: -0.25,
  });
  const text = JSON.stringify({ contentBody, opsBody });
  assert.doesNotMatch(text, /QUESTION_TEXT_SHOULD_NOT_LEAK|metrics-user@example.org|user-metrics-|424242424|SECRET_PAYLOAD|unit-secret|entry-secret|model-a|daily-2026|weekly-2026|1001/);

  const emptySql = nodeSql(database());
  const emptyContent = await content.readContentMetrics(emptySql, range);
  const emptyOps = await ops.readOpsMetrics(emptySql, range);
  assert.deepEqual(emptyContent.content.entries, {
    total: 0, byStatus: { draft: 0, published: 0, hidden: 0 }, featured: 0,
    added: 0, previousAdded: 0, delta: 0, featuredAdded: 0, previousFeaturedAdded: 0, featuredDelta: 0,
  });
  assert.equal(emptyContent.content.qa.total, 0);
  assert.equal(emptyContent.review.reviewCandidates.delta, null);
  assert.equal(emptyContent.review.quarantined.count, 0);
  assert.deepEqual(emptyOps.reports.runs, {
    total: 0, published: 0, previousTotal: 0, previousPublished: 0, delta: 0, publishedDelta: 0, byStatus: {}, byReason: {},
  });
  assert.equal(emptyOps.reports.deliveries.successRate, null);
  assert.equal(emptyOps.reports.deliveries.delta, null);
  assert.equal(emptyOps.mail.subscribers.enabled, 0);
  assert.equal(emptyOps.mail.deliveries.successRate, null);
});

/**
 * Whole-index counts that stay. A period filter must SEARCH. A bare SCAN of a table fails.
 * Reasons are the row cost: partial indexes hold only the queue, the two covering counts walk one row per item.
 */
const ALLOWED_INDEX_SCANS: Record<string, string> = {
  entries: 'featured = 1, pending_at IS NOT NULL, and open nominations walk partial indexes entries_featured, entries_pending_at, and entries_nominations_open',
  public_knowledge: 'the current total walks public_knowledge_created, one index row per item, admin page only',
  public_qa: 'the current total walks public_qa_asked, one index row per public Q&A, admin page only',
  topic_nodes: 'the folder catalog is a few rows; the count walks topic_nodes_sibling_position',
  review_candidates: 'review_candidates_open holds only rows with approved = 0',
  mail_subscriptions: 'mail_subscriptions_on holds only enabled switches',
};

const PERIOD_INDEX: Record<string, string> = {
  ENTRY_ADDED_SQL: 'entries_created',
  FEATURED_ADDED_SQL: 'entries_featured',
  KNOWLEDGE_ADDED_SQL: 'public_knowledge_created',
  QA_ADDED_SQL: 'public_qa_asked',
  INTERVIEW_ADDED_SQL: 'interview_submissions_state',
  TOPIC_ADDED_SQL: 'topic_nodes_created',
  ASSIGNMENT_ADDED_SQL: 'topic_labels_updated',
  PENDING_ADDED_SQL: 'entries_pending_at',
  NOMINATION_ADDED_SQL: 'entries_nominated_at',
  QUARANTINE_ADDED_SQL: 'dashboard_review_decisions_quarantine',
  RUNS_SQL: 'cloud_report_runs_from',
  DELIVERY_SQL: 'cloud_report_runs_delivery_updated',
  MAIL_CHANGED_SQL: 'mail_subscriptions_updated',
  MAIL_DELIVERY_SQL: 'mail_deliveries_at',
};

type Plan = { sql: string; steps: string[] };
function recording(raw: DatabaseSync): { sql: SqlDb; plans: Plan[] } {
  const plans: Plan[] = [];
  const seen = new Set<string>();
  const base = nodeSql(raw);
  const note = (text: string, values: SqlValue[]) => {
    if (seen.has(text)) return;
    seen.add(text);
    plans.push({ sql: text, steps: (raw.prepare(`EXPLAIN QUERY PLAN ${text}`).all(...values) as { detail: string }[]).map((row) => row.detail) });
  };
  const wrap = (inner: SqlStatement, text: string, values: SqlValue[] = []): SqlStatement => ({
    bind: (...v) => wrap(inner.bind(...v), text, v),
    first: () => { note(text, values); return inner.first(); },
    all: () => { note(text, values); return inner.all(); },
    run: () => { note(text, values); return inner.run(); },
  });
  return {
    plans,
    sql: { prepare: (text) => wrap(base.prepare(text), text), batch: (statements) => base.batch(statements) },
  };
}

test('query plans: period filters search an index, and a count does not scan a table', async () => {
  const raw = database();
  load(raw);
  const contentRun = recording(raw);
  const opsRun = recording(raw);
  await content.readContentMetrics(contentRun.sql, rangeOf('content'));
  await ops.readOpsMetrics(opsRun.sql, rangeOf('ops'));
  const plans = [...contentRun.plans, ...opsRun.plans];
  const bad = plans.flatMap((plan) => plan.steps.filter((step) => /^SCAN /.test(step) && !/^SCAN CONSTANT ROW/.test(step)).flatMap((step) => {
    const bare = /^SCAN (\w+)$/.exec(step);
    if (bare) return [{ sql: plan.sql, step, why: 'bare table scan' }];
    const indexed = /^SCAN (\w+) USING /.exec(step);
    if (!indexed || !ALLOWED_INDEX_SCANS[indexed[1]]) return [{ sql: plan.sql, step, why: 'index scan is not an allowed count' }];
    return [];
  }));
  assert.deepEqual(bad, []);
  const bySql = new Map(plans.map((plan) => [plan.sql, plan.steps.join('\n')]));
  for (const [name, index] of Object.entries(PERIOD_INDEX)) {
    const sql = (content as Record<string, string>)[name] ?? (ops as Record<string, string>)[name];
    const steps = bySql.get(sql);
    assert.ok(steps, name);
    assert.match(steps, /SEARCH /, name);
    assert.match(steps, new RegExp(index), name);
  }
  for (const plan of plans) assert.doesNotMatch(plan.sql, /\bLIKE\b/i);
  assert.ok(Object.values(ALLOWED_INDEX_SCANS).every((reason) => reason.length > 20));
});

const adminToken = 'c'.repeat(64);
function session(raw: DatabaseSync) {
  raw.prepare('INSERT INTO admin_sessions (token_hash, expires_at) VALUES (?, ?)').run(
    createHash('sha256').update(adminToken).digest('hex'), '2099-01-01T00:00:00.000Z');
}

test('route: admins read both sections; anyone else is 401 or 403; a bad query is 400', async () => {
  const raw = database();
  load(raw);
  session(raw);
  const env = { DB: fakeD1(raw), ALLOWED_HOSTS: HOST, EDGE_ROUTES: 'admin-session,admin-metrics' };
  const call = (path: string, method = 'GET', headers: Record<string, string> = { cookie: `qb_dash=${adminToken}` }) => handleAdminMetrics(
    new Request(`https://${HOST}${path}`, { method, headers: { origin: `https://${HOST}`, ...headers } }), env, () => NOW);
  const contentRes = await call(`/api/admin/metrics?section=content&from=${FROM}&to=${TO}`);
  assert.equal(contentRes.status, 200);
  assert.equal(contentRes.headers.get('cache-control'), 'no-store');
  const contentBody = await contentRes.json() as { section: string; zone: string; asOf: string; previous: { from: string }; content: { qa: { total: number } }; reports?: unknown };
  assert.equal(contentBody.section, 'content');
  assert.equal(contentBody.zone, 'Australia/Melbourne');
  assert.equal(contentBody.asOf, '2026-10-20T01:00:00.000Z');
  assert.equal(contentBody.previous.from, '2026-09-29');
  assert.equal(contentBody.content.qa.total, 4);
  assert.equal(contentBody.reports, undefined);
  const opsRes = await call(`/api/admin/metrics?section=ops&from=${FROM}&to=${TO}`, 'HEAD');
  assert.equal(opsRes.status, 200);
  const opsBody = await opsRes.json() as { section: string; mail: { subscribers: { enabled: number } }; content?: unknown };
  assert.equal(opsBody.section, 'ops');
  assert.equal(opsBody.mail.subscribers.enabled, 3);
  assert.equal(opsBody.content, undefined);
  assert.equal((await call('/api/admin/metrics?section=content&from=2026-10-06&to=2026-10-12', 'GET', {})).status, 401);
  assert.equal((await call('/api/admin/metrics?section=content&from=2026-10-06&to=2026-10-12', 'GET', { cookie: `qb_dash=${'d'.repeat(64)}` })).status, 401);
  assert.equal((await call('/api/admin/metrics?section=other&from=2026-10-06&to=2026-10-12')).status, 400);
  assert.equal((await call('/api/admin/metrics?section=content&from=nope&to=2026-10-12')).status, 400);
  assert.equal((await call('/api/admin/metrics?section=content&from=2024-01-01&to=2025-01-01')).status, 400);
  const cross = await call('/api/admin/metrics?section=content&from=2026-10-06&to=2026-10-12', 'POST', { cookie: `qb_dash=${adminToken}`, origin: 'https://other.example' });
  assert.equal(cross.status, 403);
  assert.equal((await call('/api/admin/metrics?section=content&from=2026-10-06&to=2026-10-12', 'POST')).status, 405);
  assert.equal((await call('/api/admin/metrics?section=content&from=2026-10-06&to=2026-10-12', 'PUT')).status, 405);
  const throwing = {
    prepare(sql: string) {
      const stmt = fakeD1(raw).prepare(sql);
      if (sql.includes('admin_sessions')) return stmt;
      return { bind() { return this; }, async first() { throw new Error('boom'); }, async all() { throw new Error('boom'); }, async run() { throw new Error('boom'); } };
    },
    async batch() { return []; },
  };
  const failed = await handleAdminMetrics(
    new Request(`https://${HOST}/api/admin/metrics?section=ops&from=${FROM}&to=${TO}`, { headers: { cookie: `qb_dash=${adminToken}` } }),
    { DB: throwing, ALLOWED_HOSTS: HOST }, () => NOW);
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: '统计暂不可用', code: 'ADMIN_METRICS_FAILED' });
  assert.equal(routeModeForPath({}, '/api/admin/metrics'), 'worker');
  assert.equal(routeMode({}, 'admin-metrics'), 'worker');
});

test('edge: /api/admin/metrics always answers from the Worker without calling upstream', async () => {
  const raw = database();
  load(raw);
  session(raw);
  const env = { DB: fakeD1(raw), ALLOWED_HOSTS: HOST };
  const upstream: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => { upstream.push(String(input)); return new Response('origin', { status: 599 }); }) as typeof fetch;
  const call = (over: Record<string, unknown> = {}) => worker.fetch(new Request(`https://${HOST}/api/admin/metrics?section=content&from=${FROM}&to=${TO}`, {
    headers: { cookie: `qb_dash=${adminToken}`, origin: `https://${HOST}` },
  }), { ...env, ...over }, { waitUntil() {} } as ExecutionContext);
  try {
    const ok = await call();
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { content: { entries: { total: number } } }).content.entries.total, 5);
    assert.deepEqual(upstream, []);
  } finally { globalThis.fetch = realFetch; }
});
