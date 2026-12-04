import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { d1Sql } from '../src/db/sql.js';
import { fakeD1 } from './fake-d1.js';
import { openMigratedDb } from './helpers/migrated-d1.js';

// #1194: the recent public Q&A lookup. Rows, privacy edges and the cited links, with no model and no remote D1.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-web-agent-recent-'));
process.env.QQBOT_CONFIG_DIR = path.join(root, 'config');
const { recentCorpus, openQaPaths, searchCorpus, contextCorpus, SEARCH_SQL } = await import('../src/web-agent/edge-search.js');
const { edgeChat } = await import('../src/web-agent/edge-chat.js');
const { runAgentTurn, WEB_SYSTEM } = await import('../src/web-agent/edge-ask.js');
const { RECENT_DEFAULT_DAYS, RECENT_MAX_DAYS, RECENT_PICK_MAX, clusterRecent, formatRecent, pickWorthReading, recentDays, recentSources, recentSince, recentWithFallback, summarizeRecent } = await import('../src/web-agent/recent-qa.js');
const { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } = await import('@earendil-works/pi-ai/providers/faux');
after(() => fs.rmSync(root, { recursive: true, force: true }));

const NOW = Date.parse('2026-10-15T02:00:00Z'); // 10:00 on 2026-10-15 in Asia/Shanghai
const T = '2026-10-15T02:00:00.000Z';
const LIMITS = { dailyLimit: 20, guestDaily: 200, guestPerIpDaily: 10, timeoutMs: 60_000 };
const qa = (id: string, question: string, date: string, answer = `${question}的回答，写得比较完整。`) => ({ id, question, answer, date, url: `/qa/${id}` });

test('window arithmetic: days are whole numbers from 1 to 30, the window starts on a local date', () => {
  assert.equal(recentDays(undefined), RECENT_DEFAULT_DAYS);
  assert.equal(recentDays(0), RECENT_DEFAULT_DAYS);
  assert.equal(recentDays(31), RECENT_DEFAULT_DAYS);
  assert.equal(recentDays(1.5), RECENT_DEFAULT_DAYS);
  assert.equal(recentDays('7'), RECENT_DEFAULT_DAYS);
  assert.equal(recentDays(RECENT_MAX_DAYS), RECENT_MAX_DAYS);
  assert.equal(recentSince(NOW, 'Asia/Shanghai', 1), '2026-10-15');
  assert.equal(recentSince(NOW, 'Asia/Shanghai', 7), '2026-10-09');
  // 18:00 UTC is already the next day in Shanghai.
  assert.equal(recentSince(Date.parse('2026-10-31T18:00:00Z'), 'Asia/Shanghai', 2), '2026-10-31');
  assert.equal(recentSince(NOW, 'Asia/Shanghai', 30), '2026-09-16');
});

test('clustering groups the same topic, the pick takes one per topic, biggest topics first, 3 to 5', () => {
  const rows = [
    qa('q0000001', 'Claude Code 的 hooks 怎么配置', '2026-10-14'),
    qa('q0000002', 'Claude Code hooks 配置在哪里', '2026-10-13'),
    qa('q0000003', 'Claude Code 的 hooks 能拦截工具调用吗', '2026-10-12'),
    qa('q0000004', '本地部署 DeepSeek 需要多大显存', '2026-10-14'),
    qa('q0000005', '本地部署 DeepSeek 显存不够怎么办', '2026-10-11'),
    qa('q0000006', '面试 RAG 项目怎么讲', '2026-10-10'),
    qa('q0000007', '周末去哪里爬山', '2026-10-09'),
    qa('q0000008', '换电脑后怎么迁移开发环境', '2026-10-09'),
    qa('q0000009', 'Obsidian 同步方案有哪些', '2026-10-09'),
  ];
  const clusters = clusterRecent(rows);
  assert.ok(clusters.some(c => c.length === 3 && c.every(r => /hooks/.test(r.question))));
  assert.ok(clusters.some(c => c.length === 2 && c.every(r => /DeepSeek/.test(r.question))));
  const picks = pickWorthReading(rows);
  assert.equal(picks.length, RECENT_PICK_MAX);
  assert.deepEqual(picks.slice(0, 2).map(p => p.topicSize), [3, 2]);
  assert.match(picks[0].question, /hooks/);
  assert.equal(new Set(picks.map(p => p.id)).size, picks.length);
  assert.deepEqual(pickWorthReading(rows), picks, 'same rows, same picks');
  assert.equal(pickWorthReading(rows, 3).length, 3);
  assert.equal(pickWorthReading(rows, 50).length, RECENT_PICK_MAX);
});

test('a row without a public link or text is never picked, and a short window returns what there is', () => {
  const rows = [
    { ...qa('q0000001', '有链接的问题怎么做', '2026-10-14'), url: undefined },
    qa('q0000002', '另一个有链接的问题', '2026-10-14'),
    { ...qa('q0000003', '回答是空的问题', '2026-10-14'), answer: '  ' },
  ];
  assert.deepEqual(pickWorthReading(rows).map(p => p.id), ['q0000002']);
  assert.deepEqual(pickWorthReading([]), []);
  assert.match(formatRecent(summarizeRecent([], 7, '2026-10-09')), /最近 7 天没有公开的问答/);
  const text = formatRecent(summarizeRecent([qa('q0000002', '另一个有链接的问题', '2026-10-14')], 7, '2026-10-09'));
  assert.match(text, /最近 7 天（2026-10-09 起）公开问答共 1 条/);
  assert.match(text, /链接：\/qa\/q0000002/);
});

function seed() {
  const db = openMigratedDb();
  db.prepare("INSERT INTO users(id, email, created_at, status) VALUES (?,?,?,'active')").run('user-1', 'a@example.org', T);
  // #1235 / #1775 4A: the Q&A page opens an id only when public_turns, public_messages and dashboard_messages.qa_code all have it.
  const add = (id: string, question: string, date: string, visitor: number, projected = true, msg: { speaker?: string; t?: string; answer?: string } = {}) => {
    db.prepare('INSERT INTO public_qa (id, question, answer, asked_on, url, visitor) VALUES (?,?,?,?,?,?)').run(id, question, `${question}的回答正文`, date, `/qa/stale-${id.slice(0, 8)}`, visitor);
    if (!projected) return;
    const answerId = `b${id.slice(1)}`;
    db.prepare('INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?,?,?,?,?)').run(id, msg.t ?? `${date}T03:00:00.000Z`, 'user', msg.speaker ?? '群友1', question);
    db.prepare('INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?,?,?,?,?)').run(answerId, `${date}T03:00:05.000Z`, 'bot', 'bot', msg.answer ?? `${question}的回答正文`);
    db.prepare("INSERT INTO public_turns (question_id, answer_id, linked_by) VALUES (?,?,'recorded')").run(id, answerId);
    db.prepare('INSERT INTO dashboard_messages (id, t, role, speaker, text, group_id, qa_code) VALUES (?,?,?,?,?,1,?)').run(id, `${date}T03:00:00.000Z`, 'user', '群友1', question, id.slice(0, 8));
  };
  add('a1000001a1000001a1000001', '最新的访客可见问题怎么做', '2026-10-14', 1);
  add('a2000002a2000002a2000002', '登录用户才能看的 Obsidian 同步方案', '2026-10-14', 0);
  add('a3000003a3000003a3000003', '窗口之外的旧面试题', '2026-09-01', 1);
  add('a4000004a4000004a4000004', '本地部署 DeepSeek 需要多大显存', '2026-10-13', 1, false); // public_qa has it, the Q&A page does not (the 404 of #1235)
  // #1235: rows the page's validMessage rejects (speaker, time, publicRisk). Made-up data; they sit in the window and must never be linked.
  add('a5000005a5000005a5000005', '发言人不合法的问题怎么做', '2026-10-14', 1, true, { speaker: 'u1' });
  add('a6000006a6000006a6000006', '时间不合法的问题怎么做', '2026-10-14', 1, true, { t: 'not-a-time' });
  add('a7000007a7000007a7000007', '答案含密钥的问题怎么做', '2026-10-14', 1, true, { answer: '配置里写 password=hunter2abc 就行' });
  add('a8000008a8000008a8000008', '联系我 test@example.org 问题怎么做', '2026-10-14', 1);
  return { store: { db, close: () => db.close() }, sql: d1Sql(fakeD1(db)) };
}

test('edge query: only public_qa rows in the window, visitors never see account-only rows, links stay on site', async () => {
  const { store, sql } = seed();
  const guest = await recentCorpus(sql, '2026-10-09', 'featured');
  assert.deepEqual(guest.map(r => r.id), ['a1000001a1000001a1000001'], 'a row the Q&A page cannot open is not recommended');
  const account = await recentCorpus(sql, '2026-10-09', 'all');
  assert.deepEqual(account.map(r => r.id), ['a1000001a1000001a1000001', 'a2000002a2000002a2000002']);
  // #1574: public_qa.url here is stale (not this code's /qa path), so the link is the bare code path, which 301s to the page.
  for (const r of account) assert.equal(r.url, `/qa/${r.id.slice(0, 8)}`, 'the page\'s own short code, not public_qa.url');
  assert.deepEqual(await recentCorpus(sql, 'not-a-date', 'all'), []);
  assert.deepEqual(Object.keys(account[0]).sort(), ['answer', 'date', 'id', 'question', 'url']);
  assert.doesNotMatch(SEARCH_SQL.recent, /\bjoin\b|entries|conversation|history/i);
  store.close();
});

test('edge turn: the tool result picks by topic, the answer carries the cited links, a guest gets visitor rows only', async () => {
  const { store, sql } = seed();
  const asks: string[] = [];
  const ask = (name: string) => async (input: any) => {
    const seen = await input.recent(7);
    asks.push(`${name}:${seen}`);
    return { text: '最近有人在问：最新的访客可见问题怎么做，回答里说明了做法。' };
  };
  const run = (viewer: any, name: string) => edgeChat(viewer, '最近大家在问什么？', { delta() {}, replace() {}, status() {} }, new AbortController().signal, { sql, ask: ask(name), limits: LIMITS, now: () => NOW });
  const account = await run({ userId: 'user-1' }, 'account');
  assert.equal(account.status, 'ok');
  if (account.status === 'ok') {
    assert.match(account.text, /\[最新的访客可见问题怎么做\]\(\/qa\/a1000001\)/);
    assert.ok(account.retrieved >= 1);
  }
  const guest = await run({ guestKey: 'ab'.repeat(32) }, 'guest');
  assert.equal(guest.status, 'ok');
  const [accountSeen, guestSeen] = asks;
  assert.match(accountSeen, /登录用户才能看的 Obsidian/);
  assert.doesNotMatch(guestSeen, /登录用户才能看的|Obsidian|窗口之外的旧面试题|evil\.example/);
  assert.match(guestSeen, /最新的访客可见问题/);
  store.close();
});

test('the model gets recent_public_qa only when the host supplies it, and bad arguments are refused', async () => {
  const run = async (recent: ((days: number) => Promise<string>) | undefined, args: unknown) => {
    const core = createFauxCore({ models: [{ id: 'scripted', contextWindow: 128_000 }] });
    core.setResponses([fauxAssistantMessage(fauxToolCall('recent_public_qa', args as any), { stopReason: 'toolUse' }), fauxAssistantMessage(fauxText('好的'))]);
    const model = core.getModel();
    return runAgentTurn({ streamFn: core.streamSimple as any, model: model as any, question: '最近大家在问什么', context: '', signal: new AbortController().signal, search: async () => '', ...(recent ? { recent } : {}), hooks: { onText() {}, onStatus() {} } });
  };
  const days: number[] = [];
  const recent = async (d: number) => { days.push(d); return '结果'; };
  await run(recent, {});
  await run(recent, { days: 3 });
  await run(recent, { days: 99 });
  await run(recent, { days: 1.5 });
  const refused = await run(recent, { days: 3, group: 1 });
  // The tool schema bounds days before the host callback runs; whatever arrives is in 1..30.
  assert.deepEqual(days.slice(0, 2), [7, 3]);
  assert.ok(days.every(d => Number.isInteger(d) && d >= 1 && d <= RECENT_MAX_DAYS), String(days));
  assert.match(JSON.stringify(refused.trace?.messages), /Validation failed/);
  const without = await run(undefined, {});
  const tool = ((without.trace?.messages ?? []) as { role?: string; toolName?: string; isError?: boolean }[]).find(m => m.role === 'toolResult');
  assert.equal(tool?.isError, true, 'no tool without a host callback');
  assert.match(WEB_SYSTEM, /recent_public_qa/);
});

test('recent lists skip clarification-only answers (#1642, #1655)', async () => {
  const clarify = '你问的“是真的吗”，指代不明确，我不确定你指哪条。需要你补充一句。';
  const { store, sql } = seed();
  const id = 'a9000009a9000009a9000009';
  store.db.prepare('INSERT INTO public_qa (id, question, answer, asked_on, url, visitor) VALUES (?,?,?,?,?,?)').run(id, '是真的吗', clarify, '2026-10-14', '/qa/a9000009', 1);
  const answerId = 'b9000009b9000009b9000009';
  store.db.prepare('INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?,?,?,?,?)').run(id, '2026-10-14T03:00:00.000Z', 'user', '群友1', '是真的吗');
  store.db.prepare('INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?,?,?,?,?)').run(answerId, '2026-10-14T03:00:05.000Z', 'bot', 'bot', clarify);
  store.db.prepare("INSERT INTO public_turns (question_id, answer_id, linked_by) VALUES (?,?,'recorded')").run(id, answerId);
  store.db.prepare('INSERT INTO dashboard_messages (id, t, role, speaker, text, group_id, qa_code) VALUES (?,?,?,?,?,1,?)').run(id, '2026-10-14T03:00:00.000Z', 'user', '群友1', '是真的吗', id.slice(0, 8));
  const guest = await recentCorpus(sql, '2026-10-09', 'featured');
  assert.equal(guest.some(r => r.id === id), false);
  assert.equal(guest.some(r => r.id === 'a1000001a1000001a1000001'), true);
  assert.equal((store.db.prepare('SELECT question FROM public_qa WHERE id = ?').get(id) as { question: string }).question, '是真的吗');
  store.close();
});

test('#1235 edge: public_enabled 0 and a Q&A whose turn was withdrawn from the projection yield no links', async () => {
  const { store, sql } = seed();
  store.db.prepare("DELETE FROM public_turns WHERE question_id = 'a1000001a1000001a1000001'").run();
  assert.deepEqual((await recentCorpus(sql, '2026-10-09', 'all')).map(r => r.id), ['a2000002a2000002a2000002']);
  store.db.prepare("INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('projection', 'public_enabled', '0', '2026-10-09T00:00:00.000Z')").run();
  assert.deepEqual(await recentCorpus(sql, '2026-10-09', 'all'), []);
  store.close();
});

test('#1235 an empty window widens to 30 days once, and says so', async () => {
  const asked: number[] = [];
  const old = [qa('q0000009', '三周前的一个问题怎么做', '2026-09-25')];
  const read = async (d: number) => { asked.push(d); return summarizeRecent(d >= 30 ? old : [], d, recentSince(NOW, 'Asia/Shanghai', d)); };
  const s = await recentWithFallback(7, read);
  assert.deepEqual(asked, [7, 30]);
  assert.equal(s.widenedFrom, 7);
  assert.equal(s.days, 30);
  const text = formatRecent(s);
  assert.match(text, /最近 7 天没有新公开的问答，已放宽到最近 30 天/);
  assert.match(text, /链接：\/qa\/q0000009/);
  asked.length = 0;
  await recentWithFallback(3, async d => { asked.push(d); return summarizeRecent([qa('q0000009', '最近的问题怎么做', '2026-10-14')], d, '2026-10-12'); });
  assert.deepEqual(asked, [3], 'a window with picks is not widened');
});

test('#1235 nothing even in 30 days: the tool says there is none, with no link and no invented topics', async () => {
  const asked: number[] = [];
  const s = await recentWithFallback(7, async d => { asked.push(d); return summarizeRecent([], d, recentSince(NOW, 'Asia/Shanghai', d)); });
  assert.deepEqual(asked, [7, 30]);
  const text = formatRecent(s);
  assert.match(text, /最近 30 天没有公开的问答/);
  assert.match(text, /不要编造/);
  assert.doesNotMatch(text, /链接：|\/qa\//);
  assert.match(formatRecent(summarizeRecent([], 30, '2026-09-16')), /不要编造/);
  assert.match(WEB_SYSTEM, /如实说目前没有/);
  assert.match(WEB_SYSTEM, /不要编「今天常被问到」/);
  assert.match(WEB_SYSTEM, /链接只能来自工具结果/);
});

test('#1235 edge turn: nothing in 7 days widens to 30; nothing at all returns the honest empty text', async () => {
  const { store, sql } = seed();
  const seen: string[] = [];
  const ask = async (input: any) => { seen.push(await input.recent(7)); return { text: '好的' }; };
  const run = (now: number) => edgeChat({ userId: 'user-1' }, '最近大家在问什么？', { delta() {}, replace() {}, status() {} }, new AbortController().signal, { sql, ask, limits: LIMITS, now: () => now });
  await run(Date.parse('2026-10-25T02:00:00Z')); // 7 days back reaches 10-19: empty, 30 days reaches 10-14 and 10-13
  assert.match(seen[0], /最近 7 天没有新公开的问答，已放宽到最近 30 天/);
  assert.match(seen[0], /链接：\/qa\/a1000001\b/);
  await run(Date.parse('2026-12-25T02:00:00Z'));
  assert.match(seen[1], /最近 30 天没有公开的问答/);
  assert.doesNotMatch(seen[1], /链接：/);
  store.close();
});

test('#1235 edge: a row the page\'s validMessage rejects (speaker, time, publicRisk) is never recommended', async () => {
  const { store, sql } = seed();
  const ids = (await recentCorpus(sql, '2026-10-09', 'all')).map(r => r.id);
  assert.deepEqual(ids, ['a1000001a1000001a1000001', 'a2000002a2000002a2000002']);
  const paths = await openQaPaths(sql, ['a5000005a5000005a5000005', 'a6000006a6000006a6000006', 'a7000007a7000007a7000007', 'a8000008a8000008a8000008', 'a1000001a1000001a1000001']);
  assert.deepEqual([...paths.keys()], ['a1000001a1000001a1000001']);
  store.close();
});

test('#1289 recent sources: a link question gets a readable title, not the bare URL', () => {
  const url = 'https://example.org/docs/some/long/path?x=1';
  const picks = pickWorthReading([qa('q0000001', `${url} 这个项目是做什么的`, '2026-10-14'), qa('q0000002', url, '2026-10-13')]);
  const sources = recentSources(picks);
  assert.equal(sources.length, picks.length);
  for (const s of sources) {
    assert.ok(s.title.trim());
    assert.doesNotMatch(s.title, /https?:\/\//, 'no bare URL as a source title');
  }
  assert.equal(recentSources(pickWorthReading([qa('q0000003', '普通问题怎么做', '2026-10-14')]))[0].title, '普通问题怎么做');
});

test('#1289 search hits link the current short name, not the stale public_qa.url', async () => {
  const { store, sql } = seed();
  const id = 'a1000001a1000001a1000001';
  for (const [qid, body] of [[id, '最新的访客可见问题怎么做'], ['a4000004a4000004a4000004', '本地部署 DeepSeek 需要多大显存']]) store.db.prepare('INSERT INTO public_qa_fts (qa_id, body) VALUES (?,?)').run(qid, body);
  const open = (await openQaPaths(sql, [id])).get(id)!;
  assert.notEqual(open, '/qa/stale-a1000001');
  const found = await searchCorpus(sql, '最新的访客可见问题怎么做', 'all');
  assert.equal(found.qa.find(q => q.id === id)?.url, open);
  const ctx = await contextCorpus(sql, [{ kind: 'qa', id }], 'all');
  assert.equal(ctx.qa[0].url, open);
  // A row the page cannot open keeps the stored path as before.
  const unprojected = await searchCorpus(sql, '本地部署 DeepSeek 需要多大显存', 'all');
  assert.equal(unprojected.qa[0]?.url, '/qa/stale-a4000004');
  store.close();
});

test('#1289 search hits survive a failed short-link lookup and keep the stored path', async () => {
  const { store, sql } = seed();
  const id = 'a1000001a1000001a1000001';
  store.db.prepare('INSERT INTO public_qa_fts (qa_id, body) VALUES (?,?)').run(id, '最新的访客可见问题怎么做');
  store.db.exec('DROP TABLE kv_state');
  await assert.rejects(openQaPaths(sql, [id]), /kv_state/);
  const found = await searchCorpus(sql, '最新的访客可见问题怎么做', 'all');
  assert.equal(found.qa.find(q => q.id === id)?.url, '/qa/stale-a1000001');
  assert.equal((await contextCorpus(sql, [{ kind: 'qa', id }], 'all')).qa[0]?.url, '/qa/stale-a1000001');
  store.close();
});

test('#1574 the link is public_qa.url when it is this code\'s /qa path, never a slug from the raw question', async () => {
  const { store, sql } = seed();
  const id = 'a1000001a1000001a1000001';
  // The corpus writers store the pseudonymized path (qaSitePath / qaPublicUrl). A raw nickname in public_messages stays out of the link.
  store.db.prepare('UPDATE public_messages SET text = ? WHERE id = ?').run('@合成昵称甲乙 最新的访客可见问题怎么做', id);
  store.db.prepare('UPDATE public_qa SET url = ? WHERE id = ?').run(`/qa/a1000001-${encodeURIComponent('群友-12-最新的访客可见问题怎么做')}`, id);
  const open = (await openQaPaths(sql, [id])).get(id)!;
  assert.equal(open, `/qa/a1000001-${encodeURIComponent('群友-12-最新的访客可见问题怎么做')}`);
  for (const other of ['/qa/a2000002-别的编号', '/?view=qa&id=' + id, '/qa/a1000001', '/qa/a1000001-x?y=1']) {
    store.db.prepare('UPDATE public_qa SET url = ? WHERE id = ?').run(other, id);
    assert.equal((await openQaPaths(sql, [id])).get(id), '/qa/a1000001', other);
  }
  assert.doesNotMatch(decodeURIComponent([...(await openQaPaths(sql, [id])).values()].join()), /合成昵称/);
  store.close();
});
