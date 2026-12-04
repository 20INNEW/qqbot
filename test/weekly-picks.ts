import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fakeD1 } from './fake-d1.js';
import { presentPublicText } from '../src/dashboard/nicknames.js';
import { nicknameMaps } from '../gateway/worker/public-projection-route.js';
import worker from '../gateway/worker/index.js';
import { nodeSql, type SqlDb } from '../src/db/sql.js';
import {
  MAX_PICKS, buildDraft, generateIfMissing, generateWeekly, leaks, previousWeek, readWeekly, redact, rowUnsafe, scoreRow, spacedNicks, unregisteredNick, validWeek, weekRange,
  type PublicQaRow,
} from '../src/weekly-picks/draft.js';

// #1207: fake rows only. Week of 2026-10-19 (Mon) to 2026-10-25 (Sun).
const same = (text: string) => text;
const HOST = 'site.example';
const MON = '2026-10-19';
const NOW = Date.parse('2026-10-27T01:00:00.000Z'); // Tuesday in Melbourne, so last week is MON

const qa: [string, string][] = [
  ['怎么让缓存命中率更高', '先统计热点键，再按访问频率设置过期时间，最后观察命中率变化。'],
  ['部署到测试环境要注意什么', '先确认配置齐全，迁移要先于代码执行，部署后访问首页做一次冒烟检查。'],
  ['向量检索为什么会漏掉结果', '常见原因是切块过大或相似度阈值过高，可以缩小分块并放宽阈值。'],
  ['提示词写长了模型反而变差吗', '过长的提示会稀释重点，建议把规则分层，只保留当前任务相关的约束。'],
  ['日志太多怎么排查线上问题', '先按请求标识串起一次调用，再看耗时最长的一步，必要时临时提高采样。'],
  ['接口限流应该怎么设置', '按调用方分别计数，给突发留一点余量，超限时返回明确的重试时间。'],
  ['数据库备份多久做一次合适', '按能接受的丢失时间倒推频率，并且定期演练恢复，否则备份不算数。'],
  ['老数据迁移如何做到可回滚', '分批迁移并保留旧表，校验数量与抽样内容一致后再切换读取。'],
  ['登录鉴权为什么要校验来源', '跨站请求可能借用已登录状态，写操作校验来源能挡掉这类问题。'],
];
const rows = (): PublicQaRow[] => qa.map(([question, answer], i) => ({
  id: `qa-${String(i).padStart(8, '0')}`,
  question,
  answer: `${answer}${'补充说明。'.repeat(i * 4)}\n- 要点一\n- 要点二`,
  asked_on: `2026-10-${20 + (i % 5)}`,
  url: `/qa/${i}`,
  visitor: i % 2,
}));

function database() {
  const raw = new DatabaseSync(':memory:');
  for (const file of fs.readdirSync('gateway/migrations').filter((n) => n.endsWith('.sql')).sort()) {
    raw.exec(fs.readFileSync(path.join('gateway/migrations', file), 'utf8'));
  }
  return raw;
}
function seed(raw: DatabaseSync, list: PublicQaRow[]) {
  const insert = raw.prepare('INSERT INTO public_qa (id, question, answer, asked_on, url, visitor) VALUES (?,?,?,?,?,?)');
  for (const r of list) insert.run(r.id, r.question, r.answer, r.asked_on, r.url, r.visitor);
}

test('weeks: Monday start, ISO label, previous week in Melbourne', () => {
  assert.deepEqual(weekRange('2026-10-23'), { week: MON, from: MON, to: '2026-10-25', label: '2026 年第 43 周' });
  assert.equal(previousWeek(NOW), MON);
  assert.equal(validWeek(MON), true);
  assert.equal(validWeek('2026-10-20'), false);
  assert.equal(validWeek('2026-13-01'), false);
});

test('redact removes ids, emails, links, mentions and CQ codes; leaks catches what is left', () => {
  const dirty = '联系 someone@example.org 或 QQ 123456789，群 987654321，@某某某 说 https://x.example/a [CQ:at,qq=1] 电话 138 0013 8000';
  const clean = redact(dirty);
  assert.equal(leaks(clean), false, clean);
  assert.doesNotMatch(clean, /@|\d{5,}|https?:|CQ/);
  assert.equal(leaks('群 123456'), true);
  assert.equal(leaks('a@b'), true);
});

test('scoring: a full structured visitor answer beats a thin or refusing one', () => {
  const base: PublicQaRow = { id: 'qa-00000001', question: '怎么处理缓存问题', answer: '短', asked_on: MON, url: '/qa/1', visitor: 0 };
  const full = { ...base, answer: `${'详细步骤。'.repeat(80)}\n- 一\n- 二`, visitor: 1 };
  const refuse = { ...full, answer: '抱歉，我不知道。' };
  assert.ok(scoreRow(full) > scoreRow(base));
  assert.ok(scoreRow(base) > scoreRow(refuse));
});

test('draft: 3 to 7 items from the week, each with a site link, no leaks, topics not repeated', () => {
  const list = rows();
  list.push({ ...list[0]!, id: 'qa-dup00001', url: '/qa/dup' }); // same text as the first: skipped as a repeat
  list.push({ ...rows()[1]!, id: 'qa-old00001', asked_on: '2026-10-12', url: '/qa/old' }); // other week
  list.push({ ...rows()[2]!, id: 'qa-nolink01', question: '没有链接的问题怎么处理', url: null });
  list.push({ ...rows()[3]!, id: 'qa-badurl01', question: '外链问题怎么处理才好', url: 'https://other.example/x' });
  const result = buildDraft(list, '2026-10-23', same);
  assert.equal(result.status, 'pending');
  assert.equal(result.enough, true);
  const { items } = result.draft;
  assert.ok(items.length >= 3 && items.length <= MAX_PICKS);
  assert.equal(new Set(items.map((i) => i.title)).size, items.length);
  for (const item of items) {
    assert.match(item.url, /^\/qa\//);
    assert.ok(item.askedOn >= MON && item.askedOn <= '2026-10-25');
    assert.equal(leaks(`${item.title}${item.summary}`), false);
  }
  assert.ok(!items.some((i) => ['/qa/dup', '/qa/old'].includes(i.url)));
  assert.equal(result.draft.week, MON);
  assert.equal(result.draft.title, '每周精选 · 2026 年第 43 周');
  assert.ok(items.every((_, i) => i === 0 || items[i - 1]!.score >= items[i]!.score));
});

test('redact follows redactTerm (#1214): NFKC, then separators ignored before judging digit runs', () => {
  // Made-up examples, none of them real contacts.
  const cases: [string, RegExp][] = [
    ['手机 138.0013.8000 联系', /138|0013|8000/],
    ['手机 １３８　００１３　８０００ 联系', /[0-9０-９]{3}/],
    ['手机 138-0013-8000 联系', /138|0013/],
    ['群 ９８７６５４３２１ 里问过', /[0-9９８７６５４３２１]{5}/],
    ['邮箱 demo＠example.org 联系', /demo|example/],
    ['邮箱 demo at example dot org 联系', /demo|example/],
    ['邮箱 demo (at) example (dot) org 联系', /demo|example/],
    ['邮箱 demo[at]example[dot]org 联系', /demo|example/],
    ['微信 wxid_demo123 来找我', /wxid_demo123/],
    ['加 vx：demo_wechat88 一起聊', /demo_wechat88/],
    ['微信号: Demo-Chat2024 欢迎', /Demo-Chat2024/],
    ['昵称：小样本同学 提过这个问题', /小样本同学/],
    ['我叫试验用户 的经验', /试验用户/],
    ['登录后可以查看完整记录。先看公开部分。', /登录后/],
  ];
  for (const [input, gone] of cases) {
    const out = redact(input);
    assert.doesNotMatch(out, gone, `${input} -> ${out}`);
    assert.equal(leaks(out), false, `${input} -> ${out}`);
  }
  assert.equal(redact('登录后可以查看完整记录。先看公开部分。'), '先看公开部分。');
  // Short numbers and plain words stay.
  assert.equal(redact('gpt 4o 2024 版本'), 'gpt 4o 2024 版本');
  // Forms redact would miss are caught by leaks, so the row is dropped.
  for (const raw of ['１３８．００１３．８０００', 'demo at example dot org', 'wx: demo_wechat88', '登录后查看', '昵称：某某同学', 'a＠b']) {
    assert.equal(leaks(raw), true, raw);
  }
});

test('draft: nicknames, login-only wording and disguised contacts are cut from a public row', () => {
  const list = rows().slice(0, 4);
  list[0] = {
    ...list[0]!,
    question: '怎么联系 demo at example dot org 处理缓存问题呢',
    answer: `${list[0]!.answer} 昵称：测试用户甲 说过。手机 138.0013.8000。微信 wxid_demo123。登录后可以看到更多。`,
  };
  const text = JSON.stringify(buildDraft(list, MON, same).draft);
  assert.doesNotMatch(text, /测试用户甲|138|wxid_demo123|example|登录后|\bat\b/);
});

test('draft: sensitive text in a public row is cut out, and a row that cannot be made clean is dropped', () => {
  const list = rows().slice(0, 4);
  list[0] = { ...list[0]!, question: '怎么联系 a.b@example.org 处理缓存问题呢', answer: `${list[0]!.answer} 群 123456789 的 @小明 也问过` };
  const result = buildDraft(list, MON, same);
  const text = JSON.stringify(result.draft);
  assert.doesNotMatch(text, /@|\d{5,}|example\.org|小明/);
});

test('fewer than 3 usable rows is insufficient, not a padded draft', () => {
  const result = buildDraft(rows().slice(0, 2), MON, same);
  assert.equal(result.status, 'pending');
  assert.equal(result.enough, false);
  assert.equal(result.draft.items.length, 2);
});

test('store: generate twice replaces the week, and the scheduled run only fills a missing week', async () => {
  const raw = database();
  seed(raw, rows());
  const sql = nodeSql(raw);
  assert.equal(await generateIfMissing(sql, NOW, same), 'pending');
  const first = await readWeekly(sql, MON);
  assert.equal(first?.status, 'pending');
  assert.equal(await generateIfMissing(sql, NOW, same), 'exists');
  await generateWeekly(sql, MON, NOW + 1000, same);
  const second = await readWeekly(sql, MON);
  assert.deepEqual(second?.draft, first?.draft);
  assert.equal((raw.prepare('SELECT COUNT(*) AS n FROM weekly_picks').get() as { n: number }).n, 1);
  // The next week repeats the run on its own rows.
  const next = Date.parse('2026-11-03T01:00:00.000Z');
  raw.exec("INSERT INTO public_qa (id, question, answer, asked_on, url, visitor) VALUES ('qa-next0001','下周的问题怎么处理','先这样再那样处理，然后复查。','2026-10-27','/qa/n1',0)");
  assert.equal(await generateIfMissing(sql, next, same), 'insufficient');
  assert.equal((raw.prepare('SELECT COUNT(*) AS n FROM weekly_picks').get() as { n: number }).n, 2);
});

test('the draft never reads group messages or unpublished tables', async () => {
  const raw = database();
  seed(raw, rows());
  const inner = nodeSql(raw);
  const queries: string[] = [];
  const sql: SqlDb = {
    prepare(query: string) {
      queries.push(query);
      return inner.prepare(query);
    },
    batch: (statements) => inner.batch(statements),
  };
  await generateIfMissing(sql, NOW, same);
  assert.ok(queries.length > 0);
  const tables = queries.flatMap((q) => {
    const cleaned = q.replace(/\bDO\s+UPDATE\s+SET\b/gi, '');
    return [...cleaned.matchAll(/\b(?:FROM|INTO|UPDATE|JOIN)\s+([a-z_]+)/gi)].map((m) => m[1]!.toLowerCase());
  });
  assert.deepEqual([...new Set(tables)].sort(), ['public_qa', 'weekly_picks']);
});

const adminToken = 'e'.repeat(64);
function setup(extra: Record<string, unknown> = {}) {
  const raw = database();
  seed(raw, rows());
  raw.prepare('INSERT INTO admin_sessions(token_hash, expires_at) VALUES (?, ?)').run(
    createHash('sha256').update(adminToken).digest('hex'), '2099-01-01T00:00:00.000Z',
  );
  const env: Record<string, unknown> = {
    DB: fakeD1(raw), ALLOWED_HOSTS: HOST, EDGE_ROUTES: 'admin-session,admin-weekly-picks', ENVIRONMENT: 'staging',
    GATEWAY_KEY: 'k', UPSTREAM_ORIGIN: 'https://origin.example', ...extra,
  };
  const call = (method: string, query = '', headers: Record<string, string> = { cookie: `qb_dash=${adminToken}` }, e = env) =>
    worker.fetch(new Request(`https://${HOST}/api/admin/weekly-picks${query}`, { method, headers: { origin: `https://${HOST}`, ...headers } }), e, { waitUntil() {} });
  return { raw, env, call };
}

test('staging route: admin-only, POST generates, GET lists and reads, bad week is 400', async () => {
  const { call } = setup();
  assert.equal((await call('GET', '', {})).status, 401);
  assert.equal((await call('POST', '', { cookie: `qb_dash=${adminToken}`, 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await call('GET', `?week=${MON}`)).status, 404);
  assert.equal((await call('GET', '?week=2026-10-20')).status, 400);
  const made = await call('POST', `?week=${MON}`);
  assert.equal(made.status, 200);
  const body = await made.json() as { status: string; draft: { items: { url: string }[] } };
  assert.equal(body.status, 'pending');
  assert.ok(body.draft.items.every((i) => i.url.startsWith('/qa/')));
  const list = await (await call('GET')).json() as { items: { week: string }[] };
  assert.deepEqual(list.items.map((i) => i.week), [MON]);
  const read = await call('GET', `?week=${MON}`);
  assert.equal(read.status, 200);
  assert.doesNotMatch(JSON.stringify(await read.json()), /@|\d{5,}/);
});

test('outside staging the route answers 404 and the scheduled run writes nothing', async () => {
  const { raw, call, env } = setup({ ENVIRONMENT: undefined });
  assert.equal((await call('POST', `?week=${MON}`)).status, 404);
  assert.equal((await call('GET')).status, 404);
  await worker.scheduled({}, env, { waitUntil() {} });
  assert.equal((raw.prepare('SELECT COUNT(*) AS n FROM weekly_picks').get() as { n: number }).n, 0);
});

test('staging scheduled run fills last week once', async () => {
  const { raw, env } = setup();
  const { scheduledWeeklyPicks } = await import('../gateway/worker/admin-weekly-picks-route.js');
  await scheduledWeeklyPicks(env, () => NOW);
  await scheduledWeeklyPicks(env, () => NOW);
  assert.equal((raw.prepare('SELECT COUNT(*) AS n FROM weekly_picks WHERE week = ?').get(MON) as { n: number }).n, 1);
});

test('redact: Chinese-numeral ids, 。 as the dot, zero-width characters and list residue (#1207 QA)', () => {
  const cases: [string, RegExp][] = [
    ['QQ 号是 一二三四五六七八九 记一下', /[一二三四五六七八九]{3}/],
    ['电话 幺三八 零零一三 八零零零', /[幺零八]{3}/],
    ['邮箱 demo@example。org 联系', /demo|example/],
    ['邮箱 demo@mail。example。com 联系', /demo|example/],
    ['邮箱 de\u200bmo@exam\u200bple.org 联系', /demo|example|@/],
    ['邮箱 demo\u2060@example\u200d.org 联系', /demo|example|@/],
  ];
  for (const [input, gone] of cases) {
    const out = redact(input);
    assert.doesNotMatch(out, gone, `${input} -> ${out}`);
    assert.equal(leaks(out), false, `${input} -> ${out}`);
    assert.equal(leaks(input), true, input);
  }
  // Ordinary short numerals and years stay.
  assert.equal(redact('二零二六年 第一二三 步'), '二零二六年 第一二三 步');
  // A list or heading marker does not survive into the summary; its text does.
  assert.equal(redact('- 切流\n- 观察\n1. 回滚\n## 小结\n**重点**内容'), '切流 观察 回滚 小结 重点内容');
  const draft = buildDraft(rows().map((r) => ({ ...r, answer: `- 切流\n- 观察\n${r.answer}` })), MON, same).draft;
  assert.ok(draft.items.length >= 3);
  for (const item of draft.items) assert.doesNotMatch(item.summary, /^[-*+•]|\s[-*+•]\s/);
});

test('draft text goes through the public nickname pass: a made-up nickname never reaches the draft or the route', async () => {
  const nick = '阿狸同学';
  const { raw, call } = setup();
  raw.prepare('UPDATE public_qa SET answer = ?, question = ? WHERE id = ?').run(
    `${nick}试过先分批迁移再切换读取，${nick} 说回滚要提前演练，结果很稳。${'补充说明。'.repeat(20)}`,
    `${nick}问数据库迁移怎么回滚`, 'qa-00000007',
  );
  raw.prepare('INSERT INTO dashboard_pseudonyms (hash, seq, nick) VALUES (?, 1, ?)').run('a'.repeat(16), nick);
  const made = await call('POST', `?week=${MON}`);
  assert.equal(made.status, 200);
  const text = JSON.stringify(await made.json());
  assert.doesNotMatch(text, new RegExp(nick));
  assert.match(text, /群友 \d+/);
  const read = await (await call('GET', `?week=${MON}`)).text();
  assert.doesNotMatch(read, new RegExp(nick));
  assert.doesNotMatch((raw.prepare('SELECT draft FROM weekly_picks').get() as { draft: string }).draft, new RegExp(nick));
});

test('without the nickname pass, a nickname with no cue words would carry through (the test above is not vacuous)', () => {
  const list = rows().slice(0, 4);
  list[0] = { ...list[0]!, answer: `请教阿狸同学怎么先分批迁移再切换。${list[0]!.answer}` };
  assert.match(JSON.stringify(buildDraft(list, MON, same).draft), /阿狸同学/);
  // With cue words the row is dropped even without the pass.
  list[0] = { ...list[0]!, answer: `阿狸同学说先分批迁移再切换。${rows()[0]!.answer}` };
  assert.doesNotMatch(JSON.stringify(buildDraft(list, MON, same).draft), /阿狸同学/);
});

// --- #1207 review round: status, unregistered nicknames, spaced nicknames, the shared privacy rule ---

const withRow = (patch: Partial<PublicQaRow>): PublicQaRow[] => [{ ...rows()[0]!, id: 'qa-extra001', url: '/qa/x1', ...patch }, ...rows().slice(1)];
const titles = (list: PublicQaRow[]) => buildDraft(list, MON, same).draft.items.map((i) => i.title);

test('status: the generator only writes pending; published rows are kept and a withdrawn one goes back to pending', async () => {
  const raw = database();
  seed(raw, rows());
  const sql = nodeSql(raw);
  assert.equal((await generateWeekly(sql, MON, NOW, same)).status, 'pending');
  const row = () => raw.prepare('SELECT status, picks FROM weekly_picks WHERE week = ?').get(MON) as { status: string; picks: number };
  assert.equal(row().status, 'pending');
  assert.ok(row().picks >= 3);
  // The schema accepts the three states only. The generator's own default is pending.
  assert.throws(() => raw.exec("UPDATE weekly_picks SET status = 'ready'"));
  raw.exec("UPDATE weekly_picks SET status = 'published'");
  raw.exec("DELETE FROM public_qa WHERE id <> 'qa-00000000'");
  const kept = await generateWeekly(sql, MON, NOW + 1000, same);
  assert.equal(kept.kept, true);
  assert.equal(row().status, 'published');
  assert.ok(row().picks >= 3, 'a rerun must not replace a published draft');
  raw.exec("UPDATE weekly_picks SET status = 'withdrawn'");
  assert.equal((await generateWeekly(sql, MON, NOW + 2000, same)).kept, false);
  assert.equal(row().status, 'pending');
  assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM weekly_picks WHERE status <> 'pending'").get() as { n: number }).n, 0);
});

test('status: POST on a published week is 409 and leaves it alone', async () => {
  const { call, raw } = setup();
  assert.equal((await call('POST', `?week=${MON}`)).status, 200);
  raw.exec("UPDATE weekly_picks SET status = 'published'");
  assert.equal((await call('POST', `?week=${MON}`)).status, 409);
  assert.equal((raw.prepare('SELECT status FROM weekly_picks').get() as { status: string }).status, 'published');
});

test('unregistered nicknames drop the row (made-up examples)', () => {
  assert.equal(unregisteredNick('群友“阿狸同学”说可以先迁移'), true);
  assert.equal(unregisteredNick('阿狸同学说先分批迁移'), true);
  assert.equal(unregisteredNick('群友 A 说先分批迁移'), false);
  for (const text of ['群友“阿狸同学”建议先分批迁移。', '阿狸同学说先分批迁移再切换。']) {
    assert.ok(!titles(withRow({ question: text })).some((t) => t.includes('阿狸')), `question: ${text}`);
    const answered = buildDraft(withRow({ answer: text }), MON, same).draft;
    assert.doesNotMatch(JSON.stringify(answered), /阿狸/, `answer: ${text}`);
    assert.ok(!answered.items.some((i) => i.url === '/qa/x1'), 'the row is dropped as a whole');
  }
});

test('each written form of an unregistered nickname drops the row (made-up examples)', () => {
  const forms = [
    '阿狸同学：我觉得可以先分批迁移',
    '我和阿狸同学聊过简历怎么写',
    '阿 狸 同 学说先分批迁移',
    '「阿狸同学」说先分批迁移',
    '有人叫“阿狸同学”问过这个问题',
    '昵称“阿狸同学”问过这个问题',
    '网名「阿狸同学」问过这个问题',
    '“阿狸同学”：先分批迁移',
  ];
  for (const text of forms) {
    assert.equal(unregisteredNick(text), true, text);
    assert.equal(rowUnsafe(text), true, text);
    assert.ok(!titles(withRow({ question: text })).some((t) => t.includes('阿')), `question: ${text}`);
    const answered = buildDraft(withRow({ answer: text }), MON, same).draft;
    assert.doesNotMatch(JSON.stringify(answered), /问过|聊过|阿狸|分批迁移再|迁移$/, `answer: ${text}`);
    assert.ok(!answered.items.some((i) => i.url === '/qa/x1'), `row dropped as a whole: ${text}`);
  }
  for (const text of ['他叫小明，先分批迁移', '“分批迁移”是个好办法', '同学们都觉得可以先分批迁移']) {
    assert.equal(unregisteredNick(text), false, text);
  }
});

test('ISO dates and year ranges are kept as they are', () => {
  for (const text of ['2026-10-19 至 2026-10-25 的问题汇总', '2020-2024 年的变化', '2026-10-19 – 2026-10-25']) {
    assert.equal(rowUnsafe(text), false, text);
    const draft = buildDraft(withRow({ visitor: 1, question: `前端打包体积${text}怎么压缩`, answer: `${text}，先分析依赖再拆分入口，最后对比体积变化。${"补充说明。".repeat(40)}` }), MON, same).draft;
    const row = draft.items.find((i) => i.url === '/qa/x1');
    assert.ok(row, `row kept: ${text}`);
    assert.ok(row.title.includes(text) && row.summary.includes(text), `text unchanged: ${text}`);
  }
});

test('a long digit run next to a date still drops the row', () => {
  assert.equal(rowUnsafe('2026-10-19 之后 1234567 这串数字'), true);
  assert.equal(rowUnsafe('2020-2024 年 12345678901'), true);
});

test('a registered nickname with spaces between its characters is replaced too', () => {
  const swap = (text: string) => text.replace(/小周同学/g, '群友 B');
  const present = spacedNicks(swap, ['小周同学']);
  assert.equal(present('小 周 同 学说先分批迁移'), '群友 B说先分批迁移');
  assert.equal(present('小\u200b周\u3000同学说好'), '群友 B说好');
  assert.equal(present('小周同学说好'), '群友 B说好');
  const draft = buildDraft(withRow({ question: '小 周 同 学 建议怎么迁移老数据', answer: '小 周 同 学说先分批迁移，再校验数量。' }), MON, present).draft;
  assert.doesNotMatch(JSON.stringify(draft), /小\s*周/);
});

test('shared privacy rule: any spelling of an address or number drops the whole row, in the title and the summary', () => {
  const cases = [
    '联系 fake.user (@) example.com 问一下', '联系 fake.user＠example点com 问一下', '联系 fake.user 艾特 example 点 com 问一下',
    '联系 fake.user at example dot com 问一下', '加我 壹贰叁肆伍陆柒捌玖 问一下', '加我 1 2 3 4 5 6 7 8 问一下', '加我 一二三四五六 问一下',
  ];
  for (const text of cases) {
    assert.equal(rowUnsafe(text), true, text);
    const inTitle = buildDraft(withRow({ question: `${text}，怎么部署` }), MON, same).draft;
    const inSummary = buildDraft(withRow({ answer: `${text}，然后重启服务。` }), MON, same).draft;
    for (const draft of [inTitle, inSummary]) {
      assert.ok(!draft.items.some((i) => i.url === '/qa/x1'), text);
      assert.doesNotMatch(JSON.stringify(draft), /fake|example|壹贰|1 2 3|一二三/, text);
    }
  }
  // A date and a plain link are not identifiers.
  assert.equal(rowUnsafe('2026-10-20 上线，详见 https://site.example/qa/123456'), false);
});

// The full present pass (presentPublicText -> redactPublicAccounts) used to drop 「2020-2024」 before any date check ran.
const publicPresent = (text: string) => presentPublicText(text, nicknameMaps([], undefined, []), false);

test('present pass: ISO dates and year ranges survive the public presenter, QQ-cued numbers do not', () => {
  assert.equal(publicPresent('2020-2024 年的变化').includes('2020-2024'), false, 'the bare presenter does drop it (not vacuous)');
  for (const text of ['2020-2024 年的变化', '2026-10-19 至 2026-10-25 的问题汇总', '2026-10-19 – 2026-10-25']) {
    const draft = buildDraft(withRow({ visitor: 1, question: `前端打包体积${text}怎么压缩`, answer: `${text}，先分析依赖再拆分入口，最后对比体积变化。${'补充说明。'.repeat(40)}` }), MON, publicPresent).draft;
    const row = draft.items.find((i) => i.url === '/qa/x1');
    assert.ok(row, `row kept: ${text}`);
    assert.ok(row.title.includes(text) && row.summary.includes(text), `text unchanged: ${text}`);
  }
  for (const text of ['QQ号 2020-2024', 'qq：2021-2023', '群号 2020-2024', '账号2022-2024']) {
    assert.equal(rowUnsafe(text), true, text);
    assert.equal(leaks(redact(text)), false, `redact: ${text}`);
    assert.doesNotMatch(redact(text), /20\d\d-/, text);
    const draft = buildDraft(withRow({ visitor: 1, question: `前端打包体积怎么压缩`, answer: `${text}，先分析依赖再拆分入口，最后对比体积变化。${'补充说明。'.repeat(40)}` }), MON, publicPresent).draft;
    assert.doesNotMatch(JSON.stringify(draft), /20\d\d-20\d\d/, `cued number never reaches the draft: ${text}`);
  }
});

// #1257: more cue words and more nickname spellings. Every case runs the full present flow (buildDraft -> presentPublicText).
const fullDraft = (patch: Partial<PublicQaRow>) => buildDraft(withRow({ visitor: 1, ...patch }), MON, publicPresent).draft;
const BODY = `，先分析依赖再拆分入口，最后对比体积变化。${'补充说明。'.repeat(40)}`;

test('cue words before a year range or number never let it reach the draft (made-up examples)', () => {
  const cued = [
    '企鹅 2020-2024', '我的企鹅是 2020-2024', 'Q Q 2020-2024', 'QQ（2020-2024）', 'QQ【2020-2024】', '微信 2020-2024', 'QQ:2020/2024',
    'vx 2020-2024', 'wx：2020-2024', '电话 2020-2024', '手机 2020-2024', '手机号 2020-2024', 'Q  Q：（2020-2024）', '微信号【2020-2024】',
  ];
  for (const text of cued) {
    assert.equal(rowUnsafe(text), true, `rowUnsafe: ${text}`);
    assert.doesNotMatch(redact(text), /20\d\d[-/]20\d\d/, `redact: ${text}`);
    for (const patch of [{ answer: `${text}${BODY}` }, { question: `前端打包体积${text}怎么压缩` }]) {
      const draft = fullDraft(patch);
      assert.doesNotMatch(JSON.stringify(draft), /20\d\d[-/]20\d\d/, `number never reaches the draft: ${text}`);
    }
  }
});

test('cue words do not hurt plain dates and year ranges (no regression)', () => {
  for (const text of ['2020-2024 年的变化', '手机销量 2020-2024 年的变化', '企鹅这个词在 2020-2024 年的变化', '微信小程序 2026-10-19 发布', '电话会议 2026-10-19 至 2026-10-25']) {
    assert.equal(rowUnsafe(text), false, text);
    const item = fullDraft({ question: `前端打包体积怎么压缩`, answer: `${text}${BODY}` }).items.find((i) => i.url === '/qa/x1');
    assert.ok(item, `row kept: ${text}`);
    assert.ok(item.summary.includes(text), `text unchanged: ${text}`);
  }
});

test('more spellings of an unregistered nickname drop the row (made-up examples)', () => {
  const forms = ['【阿狸同学】说先分批迁移', '<阿狸同学>说先分批迁移', '＜阿狸同学＞说先分批迁移', '阿狸同学（群友）说先分批迁移', '阿狸同学(群友)说先分批迁移', '群友阿狸说先分批迁移', '群友 阿 狸 说先分批迁移', '《阿狸》建议先分批迁移', '阿狸（群友）问怎么回滚'];
  for (const text of forms) {
    assert.equal(unregisteredNick(text), true, text);
    for (const patch of [{ question: `${text}。` }, { answer: `${text}${BODY}` }]) {
      const draft = fullDraft(patch);
      assert.ok(!draft.items.some((i) => i.url === '/qa/x1'), `row dropped: ${text}`);
      assert.doesNotMatch(JSON.stringify(draft), /阿狸/, text);
    }
  }
});

test('plain wording near those spellings stays (no extra false positives)', () => {
  for (const text of ['【注意】说明书里写了先备份', '<br>说明一下换行', 'Array<number>说明数组元素', '群友们说先分批迁移', '群友都说这个办法好用', '群友经常问怎么回滚', '群友 7557 说先分批迁移']) {
    assert.equal(unregisteredNick(text), false, text);
  }
  for (const text of ['【注意】说明书里写了先备份', '群友们说先分批迁移', '群友 7557 说先分批迁移']) {
    assert.ok(fullDraft({ answer: `${text}${BODY}` }).items.some((i) => i.url === '/qa/x1'), `row kept: ${text}`);
  }
});
