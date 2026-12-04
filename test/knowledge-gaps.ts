// #1202: the knowledge-gap pool. Synthetic rows only; the Worker route is exercised through worker.fetch on node:sqlite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fakeD1 } from './fake-d1.js';
import worker from '../gateway/worker/index.js';
import { nodeSql } from '../src/db/sql.js';
import { HIDDEN_TOPIC, cleanGapText, looksPrivate, parseGapFilters, parseGapUpdate, readKnowledgeGaps, updateKnowledgeGap } from '../src/knowledge-gaps.js';

const HOST = 'site.example';
const W1 = '2026-10-19';
const W2 = '2026-10-26';

function database() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys=ON');
  for (const f of fs.readdirSync('gateway/migrations').filter((name) => name.endsWith('.sql')).sort()) {
    raw.exec(fs.readFileSync(path.join('gateway/migrations', f), 'utf8'));
  }
  return raw;
}

function put(raw: DatabaseSync, week: string, rank: number, topic: string, count: number, extra: Record<string, unknown> = {}) {
  raw.prepare('INSERT INTO knowledge_gap_weekly(week, rank, topic, kind, count, score, samples, built_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(week, rank, topic, String(extra.kind ?? 'missing_content'), count, count * 2, JSON.stringify(extra.samples ?? [`${topic}怎么弄`]), '2026-10-27T01:00:00.000Z');
}

function setStatus(raw: DatabaseSync, week: string, topic: string, status: string, suggestion = '') {
  raw.prepare('INSERT INTO knowledge_gap_status(week, topic, status, suggestion, status_at) VALUES (?, ?, ?, ?, ?)').run(week, topic, status, suggestion, '2026-10-27T01:00:00.000Z');
}

test('migration 0064 bounds the status columns and 0057 stays untouched', () => {
  const raw = database();
  setStatus(raw, W1, '面经', 'filled');
  assert.throws(() => setStatus(raw, W1, '面经', 'ignored'), /UNIQUE|constraint/i);
  assert.throws(() => setStatus(raw, '2026-10', 'x', 'filled'), /CHECK/i);
  assert.throws(() => setStatus(raw, W1, 'x', 'done'), /CHECK/i);
  assert.throws(() => setStatus(raw, W1, 'x', 'filled', 'wiki'), /CHECK/i);
  assert.throws(() => setStatus(raw, W1, 'y'.repeat(61), 'filled'), /CHECK/i);
  assert.equal(fs.readdirSync('gateway/migrations').filter((f) => f.startsWith('0064_')).length, 1);
  assert.ok(!fs.readdirSync('gateway/migrations').some((f) => f.includes('knowledge_gaps')), 'no second gap table');
});

test('the week report reads knowledge_gap_weekly: top 20 by rank, metrics over the whole week, snapshot zero rate', async () => {
  const raw = database();
  for (let i = 1; i <= 20; i++) put(raw, W2, i, `话题${String(i).padStart(2, '0')}`, 100 - i);
  put(raw, W1, 1, '旧周', 9);
  setStatus(raw, W2, '话题02', 'filled', 'faq');
  setStatus(raw, W2, '话题03', 'ignored');
  raw.exec(`INSERT INTO analytics_snapshots(period, day, excluded_sessions, visitors, pageviews, ask_questions, ask_successes, ask_failures, ask_rate_limited, ask_empty_retrieval, ask_entry_bottom_right, ask_entry_top_bar, searches, searches_zero_result, login_page_opens, login_successes, devices_registered, onboarding_welcome, onboarding_first_question, onboarding_bind_qq, basis_version, json, written_at)
    VALUES ('week', '${W2}', 0,0,0,0,0,0,0,0,0,0, 40, 10, 0,0,0,0,0,0, 'v', '{}', '2026-10-27T01:00:00.000Z')`);
  const report = await readKnowledgeGaps(nodeSql(raw), parseGapFilters(new URLSearchParams()), Date.UTC(2026, 9, 27));
  assert.equal(report.week, W2);
  assert.deepEqual(report.weeks, [W2, W1]);
  assert.equal(report.items.length, 20);
  assert.deepEqual(report.items.slice(0, 3).map((i) => [i.id, i.topic, i.status, i.suggestion]), [[1, '话题01', 'pending', ''], [2, '话题02', 'filled', 'faq'], [3, '话题03', 'ignored', '']]);
  assert.deepEqual(report.items[0]?.samples, ['话题01怎么弄']);
  assert.deepEqual({ ...report.metrics }, { total: 20, pending: 18, filled: 1, ignored: 1, reappeared: 0, searches: 40, zeroResults: 10, zeroRate: 0.25 });
  const filtered = await readKnowledgeGaps(nodeSql(raw), parseGapFilters(new URLSearchParams('status=filled&kind=missing_content')), 0);
  assert.deepEqual(filtered.items.map((i) => [i.topic, i.status, i.suggestion]), [['话题02', 'filled', 'faq']]);
  assert.equal(filtered.metrics.total, 20, 'metrics ignore the filters');
  const older = await readKnowledgeGaps(nodeSql(raw), parseGapFilters(new URLSearchParams(`week=${W1}`)), 0);
  assert.deepEqual(older.items.map((i) => i.topic), ['旧周']);
  assert.equal(older.metrics.zeroRate, null);
});

test('an empty table is an empty report, and a filled topic is watched in later weeks', async () => {
  const raw = database();
  const sql = nodeSql(raw);
  assert.deepEqual((await readKnowledgeGaps(sql, parseGapFilters(new URLSearchParams()), 0)).items, []);
  put(raw, W1, 1, '回来了', 5);
  put(raw, W1, 2, '没再来', 4);
  put(raw, W1, 3, '待补', 3);
  setStatus(raw, W1, '回来了', 'filled');
  setStatus(raw, W1, '没再来', 'filled');
  assert.deepEqual((await readKnowledgeGaps(sql, parseGapFilters(new URLSearchParams()), 0)).items.map((i) => i.reappeared), [null, null, null], 'no later week is written yet');
  put(raw, W2, 1, '回来了', 2);
  const report = await readKnowledgeGaps(sql, parseGapFilters(new URLSearchParams(`week=${W1}`)), 0);
  assert.deepEqual(report.items.map((i) => [i.topic, i.reappeared]), [['回来了', true], ['没再来', false], ['待补', null]]);
  assert.equal(report.metrics.reappeared, 1);
});

// Invented examples only. Each one has to be dropped, in the topic and in the samples.
// #1244: spellings the write side let through (one row each is kept apart so the first list stays within the 20-row board).
const MORE_SPELLINGS = ['邮箱 demo.user(at)example.com', '邮箱 demo[at]example[dot]com', '邮箱 demo(at)example。com', '小明艾特example点com', 'demo艾特163', '联系 138。0013。8000'];
const PRIVATE_SPELLINGS = [
  '联系 138.0013.8000', '电话１３８００１３８０００', '号码 138 0013 8000', '号码 138-0013-8000', '编号 1 2 3 4 5',
  '邮箱 test＠example.com', '邮箱 test@example.com', 'mail someone at example dot com', 'mail someone (at) example (dot) com',
  '微信号 demo_wx_2026', '加微信 demo-id-77', 'wechat: demo_user_9', 'vx demo_user_9',
  '邮箱 demo艾特example点com', '邮箱 demo爱特example点com', '号码 一三八零零一三八零零零', 'qq 一二三四五六七八', '电话 幺三八 零零一三 八零零零',
];

test('everything that looks like a number, address or 微信号 is dropped on the way out, whole', async () => {
  const raw = database();
  PRIVATE_SPELLINGS.forEach((text, i) => put(raw, W1, i + 1, text, 3, { samples: [text, '正常问法', `前缀 ${text}`] }));
  put(raw, W1, 20, '面经', 1, { samples: ['面经怎么投', '2026 年校招', 'wxpython 怎么装'] });
  const { items } = await readKnowledgeGaps(nodeSql(raw), parseGapFilters(new URLSearchParams()), 0);
  assert.equal(items.length, PRIVATE_SPELLINGS.length + 1);
  for (const item of items.slice(0, PRIVATE_SPELLINGS.length)) {
    assert.equal(item.topic, HIDDEN_TOPIC, String(item.id));
    assert.deepEqual(item.samples, ['正常问法'], String(item.id));
  }
  const last = items.at(-1);
  assert.equal(last?.topic, '面经');
  assert.deepEqual(last?.samples, ['面经怎么投', '2026 年校招', 'wxpython 怎么装']);
  for (const text of PRIVATE_SPELLINGS) assert.equal(looksPrivate(text), true, text);
  assert.equal(cleanGapText('长'.repeat(100), 80).length, 80);
  assert.equal(cleanGapText(undefined, 10), '');
});

test('more spellings of an address or number are dropped whole (#1244)', async () => {
  const raw = database();
  MORE_SPELLINGS.forEach((text, i) => put(raw, W1, i + 1, text, 3, { samples: [text, '正常问法'] }));
  const { items } = await readKnowledgeGaps(nodeSql(raw), parseGapFilters(new URLSearchParams()), 0);
  assert.equal(items.length, MORE_SPELLINGS.length);
  for (const item of items) { assert.equal(item.topic, HIDDEN_TOPIC); assert.deepEqual(item.samples, ['正常问法']); }
  for (const text of MORE_SPELLINGS) assert.equal(looksPrivate(text), true, text);
});

test('plain English with at / dot is not an address (#1244)', () => {
  for (const ok of ['look at the dot product', '艾特机器人怎么用', 'look at 点积 of two vectors']) assert.equal(looksPrivate(ok), false, ok);
});

test('a dated topic keeps its date and loses only the private part (#1241)', async () => {
  for (const kept of ['2026-10-27 校招时间线', '2026年10月27日 面经', '10月27日 笔试', '20261027 offer', '2026/10/27 笔试题']) {
    assert.equal(looksPrivate(kept), false, kept);
    assert.equal(cleanGapText(kept, 60), kept);
  }
  assert.equal(cleanGapText('2026-10-27 联系 demo艾特example点com 问面经', 60), '2026-10-27 联系 [已隐藏] 问面经');
  assert.equal(cleanGapText('10月27日 加 138 0013 8000 内推', 60), '10月27日 加 [已隐藏] 内推');
  assert.equal(cleanGapText('2026年10月27日 号码 一三八零零一三八零零零', 60), '2026年10月27日 号码 [已隐藏]');
  assert.equal(cleanGapText('联系 138 0013 8000', 60), '', 'no date: still dropped whole');
  assert.equal(looksPrivate('一九九九年 二零二六年 一二三'), false, 'short Chinese digit runs are words');
  const raw = database();
  put(raw, W1, 1, '2026-10-27 校招时间线', 3, { samples: ['2026-10-27 笔试 demo艾特example点com', '10月27日 几点'] });
  const [item] = (await readKnowledgeGaps(nodeSql(raw), parseGapFilters(new URLSearchParams()), 0)).items;
  assert.equal(item.topic, '2026-10-27 校招时间线');
  assert.deepEqual(item.samples, ['2026-10-27 笔试 [已隐藏]', '10月27日 几点']);
});

test('redaction follow-up (#1246): 艾特 only counts inside an address, capital digits and 点com mixes are caught, one hidden marker', () => {
  for (const ok of ['艾特全体成员怎么用', '怎么艾特机器人', '阿特金森是谁', '爱特 这个词什么意思']) {
    assert.equal(looksPrivate(ok), false, ok);
    assert.equal(cleanGapText(ok, 60), ok);
  }
  for (const bad of ['demo艾特example点com', 'demo 阿特 example.com', 'demo at example 点com', 'demo[at]example[点]com', '号码 壹叁捌零零壹叁捌零零零', '玖捌柒陆伍']) {
    assert.equal(looksPrivate(bad), true, bad);
    assert.equal(cleanGapText(bad, 60), '', bad);
  }
  assert.equal(looksPrivate('壹贰叁'), false, 'short capital digit runs are words');
  assert.equal(cleanGapText('2026-10-27 联系 demo at example 点com 问面经', 60), '2026-10-27 联系 [已隐藏] 问面经');
  assert.equal(cleanGapText('2026-10-27 号码 壹叁捌零零壹叁捌零零零', 60), '2026-10-27 号码 [已隐藏]');
  assert.equal(HIDDEN_TOPIC, '[已隐藏]');
});

test('migration 0083 keeps old signal rows, allows web_partial_miss, and adds channels (#1694)', () => {
  const raw = new DatabaseSync(':memory:');
  raw.exec(fs.readFileSync('gateway/migrations/0057_knowledge_gap_weekly.sql', 'utf8'));
  raw.prepare("INSERT INTO knowledge_gap_signals (week, channel, text, n) VALUES ('2026-10-19', 'web_no_answer', '旧信号', 2)").run();
  raw.prepare("INSERT INTO knowledge_gap_weekly (week, rank, topic, kind, count, score, samples, built_at) VALUES ('2026-10-19', 1, '旧话题', 'missing_content', 2, 4, '[]', '2026-10-26T00:00:00.000Z')").run();
  raw.exec(fs.readFileSync('gateway/migrations/0083_knowledge_gap_partial_miss.sql', 'utf8'));
  assert.deepEqual({ ...raw.prepare('SELECT channel, text, n FROM knowledge_gap_signals').get() }, { channel: 'web_no_answer', text: '旧信号', n: 2 });
  assert.equal((raw.prepare('SELECT channels FROM knowledge_gap_weekly').get() as { channels: string }).channels, '');
  raw.prepare("INSERT INTO knowledge_gap_signals (week, channel, text, n) VALUES ('2026-10-19', 'web_partial_miss', '部分话题', 1)").run();
  assert.throws(() => raw.prepare("INSERT INTO knowledge_gap_signals (week, channel, text, n) VALUES ('2026-10-19', 'group_partial_miss', '群里短语', 1)").run());
  assert.throws(() => raw.prepare("UPDATE knowledge_gap_weekly SET channels = ?").run('x'.repeat(201)));
  assert.equal(fs.readdirSync('gateway/migrations').filter((f) => f.startsWith('0083_')).length, 1);
});

test('the admin list filters by channel; a week built before channels were stored does not match (#1694)', async () => {
  const raw = database();
  put(raw, W2, 1, '简历', 4);
  put(raw, W2, 2, '签证', 3);
  put(raw, W2, 3, '旧榜', 2);
  raw.prepare('UPDATE knowledge_gap_weekly SET channels = ? WHERE topic = ?').run('["search_zero","web_partial_miss"]', '简历');
  raw.prepare('UPDATE knowledge_gap_weekly SET channels = ? WHERE topic = ?').run('["web_no_answer"]', '签证');
  const sql = nodeSql(raw);
  const partial = await readKnowledgeGaps(sql, parseGapFilters(new URLSearchParams('channel=web_partial_miss')), 0);
  assert.deepEqual(partial.items.map((i) => i.topic), ['简历']);
  assert.equal(partial.metrics.total, 3, 'metrics ignore the channel filter');
  const full = await readKnowledgeGaps(sql, parseGapFilters(new URLSearchParams('channel=web_no_answer')), 0);
  assert.deepEqual(full.items.map((i) => i.topic), ['签证']);
  const group = await readKnowledgeGaps(sql, parseGapFilters(new URLSearchParams('channel=group_partial_miss')), 0);
  assert.deepEqual(group.items.map((i) => i.topic), []);
  assert.equal(group.metrics.total, 3);
  assert.throws(() => parseGapFilters(new URLSearchParams('channel=nope')), { status: 400 });
});

test('parse: unknown filters, bad weeks, text keys and bad ids are refused', () => {
  assert.throws(() => parseGapFilters(new URLSearchParams('status=done')), { status: 400 });
  assert.throws(() => parseGapFilters(new URLSearchParams('kind=missing')), { status: 400 });
  assert.throws(() => parseGapFilters(new URLSearchParams('week=2026-13-40')), { status: 400 });
  assert.throws(() => parseGapUpdate({ week: W1, id: 1 }), { status: 400 });
  assert.throws(() => parseGapUpdate({ week: W1, id: 1, status: 'filled', count: 9 }), { status: 400 });
  assert.throws(() => parseGapUpdate({ week: W1, topic: 'x', status: 'filled' }), { status: 400 });
  assert.throws(() => parseGapUpdate({ week: W1, id: 0, status: 'filled' }), { status: 400 });
  assert.throws(() => parseGapUpdate({ week: W1, id: 21, status: 'filled' }), { status: 400 });
  assert.throws(() => parseGapUpdate({ week: W1, id: '1', status: 'filled' }), { status: 400 });
  assert.throws(() => parseGapUpdate({ week: W1, id: 1, suggestion: 'wiki' }), { status: 400 });
  assert.throws(() => parseGapUpdate([]), { status: 400 });
  assert.deepEqual(parseGapUpdate({ week: W1, id: 3, status: 'ignored' }), { week: W1, id: 3, status: 'ignored', suggestion: undefined });
});

test('update by row id: status_at moves once, a redacted topic still saves, a missing id is false, a rebuild keeps the status', async () => {
  const raw = database();
  const sql = nodeSql(raw);
  put(raw, W1, 1, '面经', 3);
  put(raw, W1, 2, '联系 138.0013.8000', 2, { samples: ['x'] });
  const key = { week: W1, id: 1 };
  assert.equal(await updateKnowledgeGap(sql, { ...key, status: 'filled', suggestion: 'essence' }, '2026-10-27T01:00:00.000Z'), true);
  assert.equal(await updateKnowledgeGap(sql, { ...key, status: 'filled' }, '2026-10-28T01:00:00.000Z'), true);
  assert.equal(await updateKnowledgeGap(sql, { ...key, suggestion: 'faq' }, '2026-10-29T01:00:00.000Z'), true);
  assert.deepEqual({ ...raw.prepare("SELECT status, suggestion, status_at FROM knowledge_gap_status WHERE topic = '面经'").get() }, { status: 'filled', suggestion: 'faq', status_at: '2026-10-27T01:00:00.000Z' });
  assert.equal(await updateKnowledgeGap(sql, { week: W1, id: 2, status: 'ignored' }, '2026-10-27T02:00:00.000Z'), true, 'the topic is shown redacted but the id still finds the row');
  assert.deepEqual({ ...raw.prepare("SELECT status, topic FROM knowledge_gap_status WHERE topic LIKE '联系%'").get() }, { status: 'ignored', topic: '联系 138.0013.8000' });
  assert.equal(await updateKnowledgeGap(sql, { week: W1, id: 9, status: 'ignored' }, '2026-10-27T01:00:00.000Z'), false);
  assert.equal(await updateKnowledgeGap(sql, { week: W2, id: 1, status: 'ignored' }, '2026-10-27T01:00:00.000Z'), false);
  assert.equal(await updateKnowledgeGap(sql, { week: W1, id: 3 as never, suggestion: 'faq' }, '2026-10-27T01:00:00.000Z'), false);
  // The weekly job rebuilds a week with DELETE + INSERT; the status stays with the topic.
  raw.exec(`DELETE FROM knowledge_gap_weekly WHERE week = '${W1}'`);
  put(raw, W1, 1, '别的', 8);
  put(raw, W1, 2, '面经', 3);
  const { items } = await readKnowledgeGaps(sql, parseGapFilters(new URLSearchParams(`week=${W1}`)), 0);
  assert.deepEqual(items.map((i) => [i.id, i.topic, i.status, i.suggestion]), [[1, '别的', 'pending', ''], [2, '面经', 'filled', 'faq']]);
});

test('edge: /api/admin/knowledge-gaps is admin-only, persists across reads, and never calls out', async () => {
  const raw = database();
  put(raw, W2, 1, '面经', 3);
  put(raw, W2, 2, '联系 138.0013.8000', 2);
  const adminToken = 'e'.repeat(64);
  raw.prepare('INSERT INTO admin_sessions(token_hash, expires_at) VALUES (?, ?)').run(createHash('sha256').update(adminToken).digest('hex'), '2099-01-01T00:00:00.000Z');
  const env: Record<string, unknown> = { DB: fakeD1(raw), ALLOWED_HOSTS: HOST, EDGE_ROUTES: 'admin-session,admin-knowledge-gaps', GATEWAY_KEY: 'k', UPSTREAM_ORIGIN: 'https://origin.example' };
  const upstream: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => { upstream.push(String(input)); return new Response('origin', { status: 599 }); }) as typeof fetch;
  const call = (method: string, body?: unknown, headers: Record<string, string> = { cookie: `qb_dash=${adminToken}` }, e = env, query = '') =>
    worker.fetch(new Request(`https://${HOST}/api/admin/knowledge-gaps${query}`, { method, headers: { origin: `https://${HOST}`, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), e, { waitUntil() {} });
  try {
    const ok = await call('GET');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    const first = await ok.json() as { week: string; items: { topic: string; status: string }[] };
    assert.deepEqual(first.items.map((i) => [i.topic, i.status]), [['面经', 'pending'], [HIDDEN_TOPIC, 'pending']]);
    const posted = await call('POST', { week: W2, id: 1, status: 'filled', suggestion: 'essence' });
    assert.equal(posted.status, 200);
    const again = await (await call('GET', undefined, undefined, env, '?status=filled')).json() as { items: { topic: string; suggestion: string; status: string }[] };
    assert.deepEqual(again.items.map((i) => [i.topic, i.status, i.suggestion]), [['面经', 'filled', 'essence']]);
    assert.equal((await call('POST', { week: W2, id: 2, status: 'ignored' })).status, 200, 'a redacted topic saves by id');
    assert.equal((await call('POST', { week: W2, id: 7, status: 'filled' })).status, 404);
    assert.equal((await call('POST', { week: W2, id: 1, status: 'bogus' })).status, 400);
    assert.equal((await call('GET', undefined, undefined, env, '?kind=bogus')).status, 400);
    assert.equal((await call('GET', undefined, {})).status, 401);
    assert.equal((await call('POST', { week: W2, id: 1, status: 'ignored' }, {})).status, 401);
    assert.equal((await call('POST', { week: W2, id: 1, status: 'ignored' }, { cookie: `qb_dash=${adminToken}`, 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await call('PUT', {})).status, 405);
    raw.exec('DROP TABLE knowledge_gap_weekly');
    const missing = await call('GET');
    assert.equal(missing.status, 503);
    assert.deepEqual(await missing.json(), { error: '知识缺口还没建表', code: 'KNOWLEDGE_GAPS_MISSING' });
    assert.deepEqual(upstream, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('date exemption only covers real dates; a QQ-keyword number is always private (#1255)', () => {
  for (const kept of ['2026-10-19 至 2026-10-25', '2026-10-19 至 2026-10-25 的校招时间线', '2026-2027 校招', '2026年10月 面经']) {
    assert.equal(looksPrivate(kept), false, kept);
    assert.equal(cleanGapText(kept, 60), kept);
  }
  for (const bad of ['QQ：1234-5678-90', 'qq号 1234-5678-90', '扣扣 1234 5678 90', 'QQ号：12345678']) {
    assert.equal(looksPrivate(bad), true, bad);
    assert.equal(cleanGapText(bad, 60), '', bad);
  }
  assert.equal(looksPrivate('QQ：2026-10-19'), true, 'a date-shaped number after QQ is still the account');
  assert.equal(cleanGapText('QQ：2026-10-19', 60), HIDDEN_TOPIC);
  assert.equal(cleanGapText('2026-10-19 加 QQ：1234-5678-90 问面经', 60), '2026-10-19 加 [已隐藏] 问面经');
  assert.equal(cleanGapText('1234-5678-90 这串数字', 60), '');
});

test('hyphen-joined at / dot addresses are private, hyphenated English is not (#1263)', () => {
  for (const bad of ['fake.user-at-example-dot-com', 'fake-user - at - example - dot - com']) assert.equal(looksPrivate(bad), true, bad);
  for (const ok of ['look-at-the-dot-product', 'stay-at-home-dot-matrix']) assert.equal(looksPrivate(ok), false, ok);
});
