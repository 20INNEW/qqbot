import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edgeChat } from '../src/web-agent/edge-chat.js';
import { edgeLimits } from '../src/web-agent/edge-quota.js';
import { WEB_SYSTEM } from '../src/web-agent/edge-ask.js';
import { SITE_DAILY_LIMIT, SITE_HELP, bindGuidance } from '../src/web-agent/site-help.js';
import type { SqlDb } from '../src/db/sql.js';

// #1460: 站点帮助。绑定类提问不进模型、不碰存储；其余站内功能由提示词里的站点帮助回答。
const CODE = 'K7MQ4XW9';
const touched: string[] = [];
const sql = new Proxy({}, { get: (_t, k) => { touched.push(String(k)); throw new Error('storage must not be touched'); } }) as unknown as SqlDb;
const ask = async () => { throw new Error('the model must not be called'); };
const abort = new AbortController().signal;

async function chat(viewer: Parameters<typeof edgeChat>[0], message: string) {
  const out: string[] = [];
  const result = await edgeChat(viewer, message, { delta: t => out.push(t), replace: t => out.push(t) }, abort, { sql, ask });
  return { result, out: out.join('') };
}

const GUEST = { guestKey: 'g1' };
const MEMBER = { userId: 'u1' };

for (const [name, message] of [
  ['怎么绑定 QQ', '怎么绑定 QQ'],
  ['绑定qq', '绑定qq'],
  ['怎么绑定', '怎么绑定'],
  ['bare code', CODE],
  ['hyphenated code', 'K7MQ-4XW9'],
  ['绑定 + code', `绑定 ${CODE.toLowerCase()}`],
] as const) {
  test(`#1460: ${name} gets the bind steps without the model, storage or the code`, async () => {
    for (const viewer of [GUEST, MEMBER]) {
      const { result, out } = await chat(viewer, message);
      assert.equal(result.status, 'ok');
      const text = (result as { text: string }).text;
      assert.equal(out, text);
      assert.match(text, /\/account\/bind/);
      assert.match(text, /私聊发给 QQ 上的夹夹/);
      assert.match(text, /确认/);
      assert.doesNotMatch(text, /客服/);
      for (const part of [CODE, 'K7MQ', '4XW9', CODE.toLowerCase()]) assert.ok(!text.includes(part) && !text.toLowerCase().includes(part.toLowerCase()), part);
      assert.ok(!('log' in result) && !('threadId' in result));
    }
    assert.deepEqual(touched, []);
  });
}

test('#1460: the fixed answer is marked fixed so the page shows no feedback buttons', async () => {
  const { result } = await chat(MEMBER, '绑定qq');
  assert.equal((result as { fixed?: boolean }).fixed, true);
});

test('#1460: the closing paragraph is separated from step 3 and step 3 says to confirm within 5 minutes', async () => {
  const text = (await chat(MEMBER, '绑定qq')).out;
  assert.match(text, /3\. [^\n]*5 分钟内[^\n]*确认[^\n]*\n\n绑定要求你还在群里/);
  assert.equal(text.split('\n').filter(l => /^\d\. /.test(l)).length, 3);
});

test('#1460: a guest is told to log in first, a signed-in reader is not, a bound reader is told it is done', async () => {
  assert.match((await chat(GUEST, '绑定qq')).out, /\/login/);
  assert.doesNotMatch((await chat(MEMBER, '绑定qq')).out, /\/login/);
  const bound = (await chat({ userId: 'u1', qqId: 10000 }, '绑定qq')).out;
  assert.match(bound, /已经绑定/);
  assert.doesNotMatch(bound, /客服/);
});

test('#1460: other questions and long text that merely mention 绑定 are left to the model', () => {
  const v = { signedIn: true, bound: false };
  for (const m of ['每天只能聊 20 次，次数用完怎么办', '怎么投稿面经', '怎么报告问题', 'ABCDEFGH', 'HELLO123', '我想问下 Spring 的依赖注入怎么绑定 Bean', `绑定${'很长的一段话'.repeat(10)}怎么办`]) {
    assert.equal(bindGuidance(m, v), undefined, m);
  }
});

test('#1460: the site help carries the real rules and never points to a customer service', () => {
  assert.ok(WEB_SYSTEM.includes(SITE_HELP));
  for (const path of ['/account/bind', '/interviews', '/login', '/updates', '/home/profile']) assert.match(SITE_HELP, new RegExp(path));
  assert.match(SITE_HELP, /投稿公开面经：/);
  assert.match(SITE_HELP, /报告给夹夹/);
  assert.match(SITE_HELP, /10 分钟/);
  assert.match(SITE_HELP, /私聊发给 QQ 上的夹夹/);
  assert.match(SITE_HELP, new RegExp(`每天 ${SITE_DAILY_LIMIT} 次`));
  // 「客服」只出现在「不要建议」的禁令里。
  assert.deepEqual(SITE_HELP.match(/[^，；。\n]*客服[^，；。\n]*/g)?.every(s => /不要|没有客服/.test(s)), true);
});

test('#1460: the daily number in the site help is the real default limit', () => {
  assert.equal(edgeLimits({}).dailyLimit, SITE_DAILY_LIMIT);
});
