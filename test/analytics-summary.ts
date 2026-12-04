// #438: daily and weekly site summary from umami. Synthetic data and a fake umami; nothing reaches a network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { TS_NODE_ARGS } from '../scripts/ts-loader.mjs';
import {
  MissingCredentials, collectRows, localMidnight, redactTerm, renderMarkdown, reportRange, sourceKind, summarize, umamiConfig, umamiSource,
  type Row, type UmamiEvent, type UmamiEventProperty,
} from '../src/analytics/umami-summary.js';

const TZ = 'Australia/Melbourne';
let seq = 0;
function row(visitor: string, name: string, props: Row['props'] = {}, extra: Partial<Row> = {}): Row {
  const account = visitor.startsWith('u:');
  return { at: ++seq, sessionId: extra.sessionId ?? (account ? `sess-${visitor}` : visitor.slice(2)), visitor, account, view: false, name, path: '', query: '', referrer: '', props, ...extra };
}
const view = (visitor: string, path: string, referrer = '', query = '', sessionId?: string) =>
  row(visitor, '', {}, { view: true, path, referrer, query, ...(sessionId ? { sessionId } : {}) });
const opts = { period: 'week' as const, from: '2026-10-05', to: '2026-10-11' };

test('north star: one account across two sessions counts once; anonymous sessions count apart', () => {
  const s = summarize([
    row('u:acc1', '内容详情页打开', { type: '条目', id: 'e1', is_admin: false }, { sessionId: 'phone' }),
    row('u:acc1', '问夹夹回答成功', { tier: '邮箱用户', is_admin: false }, { sessionId: 'laptop' }),
    row('s:anon1', '内容详情页打开', { type: '问答', id: 'q1', is_admin: false }),
    row('s:anon2', '问夹夹回答成功', { tier: '访客', is_admin: false }),
    row('s:anon3', '站内搜索', { q: 'rag', results: 3, empty: false, is_admin: false }), // searched only: not reached
  ], opts);
  assert.equal(s.northStar.openedOrAnswered, 3);
  assert.equal(s.northStar.openedOrAnsweredAccounts, 1);
});

test('north star "confirmed useful" counts distinct visitors who voted useful, not votes', () => {
  const s = summarize([
    row('s:a', 'content_feedback', { type: '条目', id: 'e1', vote: 'useful', is_admin: false }),
    row('s:a', 'content_feedback', { type: '问答', id: 'q1', vote: 'useful', is_admin: false }),
    row('s:b', 'content_feedback', { type: '条目', id: 'e1', vote: 'not_useful', reason: 'other', is_admin: false }),
    row('u:c', 'content_feedback', { type: '条目', id: 'e2', vote: 'useful', is_admin: false }),
  ], opts);
  assert.equal(s.northStar.confirmedUseful, 2);
});

test('admins and listed test accounts are out of every number, page views and QQ绑定 included', () => {
  const s = summarize([
    row('u:admin', '内容详情页打开', { type: '条目', id: 'e1', is_admin: true }),
    view('u:admin', '/login', 'google.com'),
    row('u:admin', 'QQ绑定'),
    row('u:admin', 'content_feedback', { type: '条目', id: 'e1', vote: 'not_useful', reason: 'outdated', is_admin: false }),
    row('u:scout', '内容详情页打开', { type: '条目', id: 'e1', is_admin: false }),
    row('u:scout', '注册', { is_admin: false }),
    row('u:scout', '站内搜索', { q: 'agent', results: 0, empty: true, is_admin: false }),
    row('s:real', '内容详情页打开', { type: '条目', id: 'e1', is_admin: false }),
  ], { ...opts, excludeAccounts: ['scout'] });
  assert.equal(s.northStar.openedOrAnswered, 1);
  assert.equal(s.content.opens, 1);
  assert.equal(s.pageViews, 0);
  assert.equal(s.accounts.qqBinds, 0);
  assert.equal(s.accounts.signups, 0);
  assert.equal(s.search.count, 0);
  assert.deepEqual(s.review, []);
  assert.equal(s.excludedVisitors, 2);
});

test('content by type, search zero rate and redacted top terms', () => {
  const s = summarize([
    row('s:a', '内容详情页打开', { type: '条目', id: 'e1', title: '评测集怎么搭' }),
    row('s:a', '内容详情页打开', { type: '条目', id: 'e1', title: '评测集怎么搭' }),
    row('s:b', '内容详情页打开', { type: '问答', id: 'q1' }),
    row('s:a', '站内搜索', { q: ' RAG ', results: 4, empty: false }),
    row('s:b', '站内搜索', { q: 'rag', results: 4, empty: false }),
    row('s:b', '站内搜索', { q: 'mcp 鉴权', results: 0, empty: true }),
    row('s:c', '站内搜索', { q: 'me@example.com', results: 0, empty: true }),
    row('s:c', '站内搜索', { q: '加我 123456789', results: 0, empty: true }),
  ], opts);
  assert.deepEqual(s.content.byType, { 条目: { opens: 2, visitors: 1 }, 问答: { opens: 1, visitors: 1 } });
  assert.deepEqual(s.content.top[0], { type: '条目', id: 'e1', title: '评测集怎么搭', opens: 2 });
  assert.equal(s.search.zeroRate, 0.6);
  assert.deepEqual(s.search.topTerms, [{ term: 'rag', count: 2 }, { term: 'mcp 鉴权', count: 1 }]);
  assert.deepEqual(s.search.topZeroTerms, [{ term: 'mcp 鉴权', count: 1 }]);
  assert.equal(s.search.hiddenTerms, 2);
  const text = renderMarkdown(s);
  assert.doesNotMatch(text, /example\.com|123456789/);
});

test('ask: tiers, success rate and medians', () => {
  const s = summarize([
    row('s:a', '提问', { tier: '访客' }),
    row('s:a', '提问', { tier: '访客' }),
    row('u:b', '提问', { tier: '群友' }),
    row('u:b', '提问', { tier: '群友' }),
    row('s:a', '问夹夹回答成功', { tier: '访客', first_token_ms: 900, total_ms: 8000 }),
    row('u:b', '问夹夹回答成功', { tier: '群友', first_token_ms: 1100, total_ms: 12000 }),
    row('u:b', '问夹夹回答成功', { tier: '群友', first_token_ms: 3000, total_ms: 30000 }),
  ], opts);
  assert.deepEqual(s.ask.byTier, { 访客: { questions: 2, askers: 1 }, 群友: { questions: 2, askers: 1 } });
  assert.equal(s.ask.successRate, 0.75);
  assert.equal(s.ask.medianFirstTokenMs, 1100);
  assert.equal(s.ask.medianTotalMs, 12000);
});

test('ask entries: 首页 is counted beside 右下角 and 顶栏, and the weekly text lists all three', () => {
  const s = summarize([
    row('s:a', '问夹夹入口', { entry: '首页' }),
    row('s:b', '问夹夹入口', { entry: '首页' }),
    row('s:b', '问夹夹入口', { entry: '首页' }),
    row('s:c', '问夹夹入口', { entry: '右下角' }),
    row('s:c', '问夹夹入口', { entry: '顶栏' }),
    row('s:c', '问夹夹入口', { entry: '示例' }),
  ], opts);
  assert.deepEqual([s.ask.entryHome, s.ask.entryBottomRight, s.ask.entryTopBar], [3, 1, 1]);
  assert.match(renderMarkdown(s), /入口：首页 3 次，右下角 1 次，顶栏 1 次。/);
});

test('sources: first page view of each session, utm_source before referrer', () => {
  assert.equal(sourceKind('google.com', ''), '搜索引擎');
  assert.equal(sourceKind('baidu.com', ''), '搜索引擎');
  assert.equal(sourceKind('chatgpt.com', ''), 'AI 搜索');
  assert.equal(sourceKind('kimi.moonshot.cn', ''), 'AI 搜索');
  assert.equal(sourceKind('chat.deepseek.com', ''), 'AI 搜索');
  assert.equal(sourceKind('qzs.qq.com', ''), 'QQ');
  assert.equal(sourceKind('', 'utm_source=qq'), 'QQ');
  assert.equal(sourceKind('google.com', '?utm_source=perplexity.ai'), 'AI 搜索');
  assert.equal(sourceKind('site.example', ''), '直接');
  assert.equal(sourceKind('', ''), '直接');
  assert.equal(sourceKind('github.com', ''), '其他外链');
  assert.equal(sourceKind('notgoogle.example', ''), '其他外链');
  const s = summarize([
    view('s:a', '/', 'google.com'),
    view('s:a', '/qa', 'site.example'),
    view('s:b', '/', ''),
    view('u:c', '/', 'qq.com', '', 'c1'),
    view('u:c', '/', 'bing.com', '', 'c2'),
  ], opts);
  assert.equal(s.sources.sessions, 4);
  assert.deepEqual(s.sources.byKind, { 搜索引擎: 2, 'AI 搜索': 0, QQ: 1, 其他外链: 0, 直接: 1 });
});

test('funnels count distinct visitors per step', () => {
  const s = summarize([
    row('s:a', 'login_cta_click', { source: 'header' }),
    row('s:a', 'login_cta_click', { source: 'header' }),
    view('s:a', '/login'),
    view('s:b', '/login'),
    row('u:a', 'login_success', { method: 'code', is_new_user: true }),
    row('u:a', 'onboarding_step', { step: 1, action: 'complete' }),
    row('u:a', 'onboarding_step', { step: 2, action: 'view' }),
    row('u:a', 'QQ绑定'),
    row('s:d', '问夹夹入口', { entry: '右下角' }),
    row('s:d', '提问', { tier: '访客' }),
    row('s:e', '提问', { tier: '访客' }),
    row('s:d', '问夹夹回答成功', { tier: '访客' }),
  ], opts);
  assert.deepEqual(s.funnels.login.map((f) => f.visitors), [1, 2, 1, 1, 1, 1]);
  assert.deepEqual(s.funnels.ask.map((f) => f.visitors), [1, 2, 1, 0]);
  assert.equal(s.accounts.newUserLogins, 1);
});

test('review list: not_useful at least twice, or any outdated, sorted by not_useful', () => {
  const fb = (v: string, type: string, id: string, vote: string, reason?: string, title?: string) =>
    row(v, 'content_feedback', { type, id, vote, ...(reason ? { reason } : {}), ...(title ? { title } : {}) });
  const s = summarize([
    fb('s:1', '条目', 'e1', 'not_useful', 'off_target', '旧的选型'),
    fb('s:2', '条目', 'e1', 'not_useful', 'other'),
    fb('s:3', '条目', 'e1', 'not_useful', 'outdated'),
    fb('s:4', '条目', 'e1', 'useful'),
    fb('s:1', '问答', 'q1', 'not_useful', 'outdated'),
    fb('s:1', '问答', 'q2', 'not_useful', 'other'),
  ], opts);
  assert.deepEqual(s.review, [
    { type: '条目', id: 'e1', title: '旧的选型', useful: 1, notUseful: 3, reasons: { off_target: 1, other: 1, outdated: 1 } },
    { type: '问答', id: 'q1', title: '', useful: 0, notUseful: 1, reasons: { outdated: 1 } },
  ]);
});

test('redactTerm drops email-like and long-number words', () => {
  assert.equal(redactTerm('  Agent   Memory '), 'agent memory');
  assert.equal(redactTerm('a@b'), null);
  assert.equal(redactTerm('群号 12345'), null);
  assert.equal(redactTerm('gpt 4o 2024'), 'gpt 4o 2024');
  assert.equal(redactTerm(''), null);
  assert.equal(redactTerm(42), null);
});

test('ranges: Melbourne days and Monday-to-Sunday weeks, across the DST change', () => {
  // DST starts 2026-10-04 in Melbourne: +10 before, +11 after.
  assert.equal(new Date(localMidnight('2026-10-03', TZ)).toISOString(), '2026-10-02T14:00:00.000Z');
  assert.equal(new Date(localMidnight('2026-10-05', TZ)).toISOString(), '2026-10-04T13:00:00.000Z');
  const now = Date.parse('2026-10-14T03:00:00Z'); // Wednesday afternoon in Melbourne
  const day = reportRange('day', now, TZ);
  assert.equal(day.from, '2026-10-14');
  assert.equal(day.endAt, now);
  const week = reportRange('week', now, TZ);
  assert.deepEqual([week.from, week.to], ['2026-10-05', '2026-10-11']);
  assert.equal(new Date(week.endAt).toISOString(), '2026-10-11T13:00:00.000Z');
  const picked = reportRange('week', now, TZ, '2026-10-01');
  assert.deepEqual([picked.from, picked.to], ['2026-09-28', '2026-10-04']);
  assert.equal(picked.endAt - picked.startAt, 7 * 86_400_000 - 3_600_000);
});

test('missing credentials: a clear error, nothing summarised', () => {
  assert.throws(() => umamiConfig({ UMAMI_URL: 'https://u.example', UMAMI_USERNAME: 'r' }), (e: Error) => e instanceof MissingCredentials && /UMAMI_PASSWORD/.test(e.message));
  assert.throws(() => umamiConfig({ UMAMI_URL: 'http://u.example', UMAMI_USERNAME: 'r', UMAMI_PASSWORD: 'p' }), /https/);
  const run = spawnSync(process.execPath, [...TS_NODE_ARGS, 'scripts/analytics-weekly.ts', 'week'], {
    encoding: 'utf8', env: { PATH: process.env.PATH, NODE_PATH: process.env.NODE_PATH ?? '' },
  });
  assert.equal(run.status, 2);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /UMAMI_URL、UMAMI_USERNAME、UMAMI_PASSWORD/);
});

test('umami client: logs in, pages through events, reads fields and distinct ids', async () => {
  const siteId = '11111111-1111-4111-8111-111111111111';
  const site = `/api/websites/${siteId}`;
  const events: UmamiEvent[] = [
    { id: 'v1', sessionId: 's1', createdAt: '2026-10-06T01:00:00Z', eventType: 1, urlPath: '/', referrerDomain: 'www.Google.com', urlQuery: '' },
    { id: 'e1', sessionId: 's1', createdAt: '2026-10-06T01:01:00Z', eventType: 2, eventName: '内容详情页打开', hasData: true },
    { id: 'e2', sessionId: 's2', createdAt: '2026-10-06T01:02:00Z', eventType: 2, eventName: 'QQ绑定', hasData: false },
    { id: 'p1', sessionId: 's2', createdAt: '2026-10-06T01:03:00Z', eventType: 5 },
  ];
  const data: Record<string, UmamiEventProperty[]> = {
    e1: [
      { dataKey: 'type', stringValue: '条目', dataType: 1 },
      { dataKey: 'is_admin', stringValue: 'false', dataType: 3 },
      { dataKey: 'results', numberValue: '3.0000', dataType: 2 },
    ],
  };
  const calls: string[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.pathname === '/api/auth/login') {
      assert.deepEqual(JSON.parse(String(init?.body)), { username: 'reader', password: 'secret' });
      return Response.json({ token: 't0k' });
    }
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer t0k');
    if (url.pathname === `${site}/events`) {
      assert.equal(url.searchParams.get('startAt'), '100');
      assert.equal(url.searchParams.get('endAt'), '200');
      const page = Number(url.searchParams.get('page'));
      const size = Number(url.searchParams.get('pageSize'));
      // two pages of fake size 2: the client keeps going until it has `count` rows
      return Response.json({ data: events.slice((page - 1) * 2, page * 2), count: events.length, page, pageSize: size });
    }
    const m = url.pathname.match(/\/event-data\/(.+)$/);
    if (m) return Response.json(data[m[1]] ?? []);
    const s = url.pathname.match(/\/sessions\/(.+)$/);
    if (s) return Response.json({ id: s[1], distinctId: s[1] === 's2' ? 'acc-9' : null });
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  const source = await umamiSource(umamiConfig({ UMAMI_URL: 'https://umami.example/', UMAMI_USERNAME: 'reader', UMAMI_PASSWORD: 'secret', UMAMI_WEBSITE_ID: siteId }), fake);
  const rows = await collectRows(source, 100, 200);
  assert.deepEqual(rows.map((r) => [r.visitor, r.view, r.name, r.referrer]), [
    ['s:s1', true, '', 'google.com'],
    ['s:s1', false, '内容详情页打开', ''],
    ['u:acc-9', false, 'QQ绑定', ''],
  ]);
  assert.deepEqual(rows[1].props, { type: '条目', is_admin: false, results: 3 });
  assert.equal(calls.filter((c) => c.endsWith('/event-data/e2')).length, 0);
  assert.equal(calls.filter((c) => c.endsWith('/events')).length, 2);

  const denied = (async () => new Response('', { status: 401 })) as typeof fetch;
  await assert.rejects(umamiSource(umamiConfig({ UMAMI_URL: 'https://umami.example', UMAMI_USERNAME: 'r', UMAMI_PASSWORD: 'x', UMAMI_WEBSITE_ID: siteId }), denied), /HTTP 401/);
});
