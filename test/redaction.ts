// #1258: one redaction rule (src/redaction.ts) behind every call site. Synthetic numbers only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { hasDate, looksPrivate, maskPrivate } from '../src/redaction.js';
import { cleanGapText } from '../src/knowledge-gaps.js';
import { redactPhrase } from '../src/knowledge-gap/board.js';
import { desensitizeText } from '../src/dashboard/desensitize.js';
import { publicRisk } from '../src/dashboard/public-sanitizer.js';

// Written forms of an account number that must be caught, a date-shaped one included (#1258).
const LEAKS = ['QQ：1234-5678-90', 'QQ(2026-10-19)', 'QQ（2026-10-19）', 'qq#20261019', 'QQ账号 2026-10-19', 'QQ账号：12345678', 'QQ群 2026 1019', 'QQ群号 123456789', '加Q 20261019', '加Q 1234 5678', 'Q号 2026-10-19', 'Q号：12345678', '扣扣 1234 5678 90'];
// Kept: a version, a date range, a school year, ordinary dates.
const KEEPS = ['QQ 9.0.8 更新了', 'QQ 9.0.8', '2026-10-19-2026-10-25 的周报', '2026-10-19 至 2026-10-25', '2026-27 校招', '2026-2027 校招', '2026年10月 面经', '10月19日-10月25日 面经', 'faq号 怎么看'];

test('shared rule: every QQ spelling is private, versions / date ranges / school years are not', () => {
  for (const text of LEAKS) assert.equal(looksPrivate(text), true, text);
  for (const text of KEEPS) assert.equal(looksPrivate(text), false, text);
  assert.equal(hasDate('2026-10-19-2026-10-25'), true);
  assert.equal(hasDate('1234-5678-90'), false);
});

test('call site: cleanGapText (gap page) hides or drops each spelling and keeps the others as written', () => {
  for (const text of LEAKS) assert.ok(!/\d{4}/.test(cleanGapText(text, 60)), text);
  for (const text of KEEPS) assert.equal(cleanGapText(text, 60), text);
  assert.equal(cleanGapText('2026-10-19 加Q 20261019 问面经', 60), '2026-10-19 [已隐藏] 问面经');
});

test('call site: redactPhrase (weekly board) blanks each spelling and keeps the others', () => {
  for (const text of LEAKS) {
    const out = redactPhrase(`${text} 简历怎么写`);
    assert.ok(out === null || (!/\d{4}/.test(out) && !looksPrivate(out)), `${text} -> ${out}`);
  }
  assert.equal(redactPhrase('QQ：1234-5678-90 简历怎么写'), '简历怎么写');
  assert.equal(redactPhrase('QQ(2026-10-19) 简历怎么写'), '简历怎么写');
  for (const text of KEEPS) assert.equal(redactPhrase(text), text, text);
});

test('call site: desensitizeText (stored dashboard text) hides each spelling in its own format', () => {
  for (const text of LEAKS) {
    const out = desensitizeText(`${text} 简历`);
    assert.ok(!/\d{4}/.test(out), `${text} -> ${out}`);
  }
  assert.equal(desensitizeText('QQ：1234-5678-90 问下'), 'QQ[QQ号] 问下');
  assert.equal(desensitizeText('加我 1234-5678-90 吧'), '加我 [数字] 吧');
  assert.equal(desensitizeText('电话 13812345678'), '电话 [手机号]');
  for (const text of ['QQ 9.0.8 更新了', '2026-10-19-2026-10-25 的周报', '2026-27 校招', '2026年我们群成立3周年']) assert.equal(desensitizeText(text), text, text);
});

test('maskPrivate keeps dates and hides only the private part', () => {
  assert.equal(maskPrivate('2026-10-19 QQ：1234-5678-90 到 2026-10-25', '#'), '2026-10-19 # 到 2026-10-25');
});

// Rules main gained before #1258 landed (#1214 wxid, #1244 TLD-bound at…dot, #1246 mail providers, 。 as the dot): the shared rule keeps them.
const MAIN_LEAKS = ['加我 wxid_abc12345', 'wxid_demo99 找我', 'someone at example dot com', 'someone[at]example。com', '小明艾特example点com', '联系 abc艾特163', '联系 abc艾特gmail', '138。0013。8000', 'fake.user-at-example-dot-com', 'fake-user - at - example - dot - com'];
const MAIN_KEEPS = ['look at the dot product', 'how to look at the map', '艾特全体成员怎么设置', 'wxpython 怎么装', 'look-at-the-dot-product', 'stay-at-home-dot-matrix'];

test('shared rule keeps the rules main gained (wxid, TLD-bound at…dot, mail providers, 。 separator)', () => {
  for (const text of MAIN_LEAKS) {
    assert.equal(looksPrivate(text), true, text);
    assert.equal(cleanGapText(text, 60).includes('example') || /wxid_|\d{5}/.test(cleanGapText(text, 60)), false, text);
    assert.equal(redactPhrase(`${text} 简历怎么写`) === null || !looksPrivate(redactPhrase(`${text} 简历怎么写`)!), true, text);
  }
  for (const text of MAIN_KEEPS) assert.equal(looksPrivate(text), false, text);
});

test('the gateway plain-JS copy (gateway/lib/weekly-picks.js) agrees with src/redaction.ts', async () => {
  const gateway = await import('../gateway/lib/weekly-picks.js');
  for (const text of [...LEAKS, ...MAIN_LEAKS]) assert.equal(gateway.looksPrivate(text), true, text);
  for (const text of [...KEEPS, ...MAIN_KEEPS]) assert.equal(gateway.looksPrivate(text), false, text);
});

// #1267 (1): a spaced QQ cue (QQ 号, Q Q, q q) or a dash / tilde after QQ does not let a date-shaped number through.
const SPACED_QQ = ['QQ 号 20261019', 'Q Q 20261019', 'q q 20261019', 'QQ—20261019', 'QQ–20261019', 'QQ~20261019', 'QQ 号 2026-10-19', 'Q Q：12345678'];
// #1267 (2): a label other than QQ followed by a year range is an identifier too.
const LABEL_RANGES = ['手机号 2020-2024', '手机号：2020-2024', '手机号码 2020~2024', '手机号 2020 - 2024', '手机号 2020至2024', '微信 2020-2024', '微信号 2020-2024', '微信：2020-2024', 'vx 2020-2024', 'vx：2020~2024', 'wx 2020-2024', 'wechat 2020-2024', '电话 2020-2024', '微信 2020-2024 年', '微信 2026-10-19'];
const LABEL_KEEPS = ['微信 2020 年小程序', '微信 8.0.50 更新', 'vx 2020 校招', '2020-2024 校招', 'wxpython 2020-2024', '手机 2020 年销量'];

test('#1267: spaced QQ cues and QQ—/–/~ catch a date-shaped number at every call site', () => {
  for (const text of SPACED_QQ) {
    assert.equal(looksPrivate(text), true, text);
    assert.equal(redactPhrase(`${text} 简历怎么写`), '简历怎么写', text);
    assert.ok(!/\d{4}/.test(cleanGapText(`${text} 简历`, 60)), text);
    assert.equal(desensitizeText(`${text} 简历`), 'QQ[QQ号] 简历', text);
  }
});

test('#1267: 手机号 / 微信 / vx … + year range is private; bare years, versions and other ranges stay', async () => {
  const gateway = await import('../gateway/lib/weekly-picks.js');
  for (const text of LABEL_RANGES) {
    assert.equal(looksPrivate(text), true, text);
    assert.equal(gateway.looksPrivate(text), true, text);
    assert.ok(!/\d{4}/.test(cleanGapText(`${text} 简历`, 60)), text);
    assert.equal(redactPhrase(`${text} 简历怎么写`)?.replace(/^年 /, ''), '简历怎么写', text);
  }
  for (const text of LABEL_KEEPS) {
    assert.equal(looksPrivate(text), false, text);
    assert.equal(gateway.looksPrivate(text), false, text);
    assert.equal(cleanGapText(text, 60), text, text);
  }
  for (const text of SPACED_QQ) assert.equal(gateway.looksPrivate(text), true, text);
});

test('#1267: desensitizeText keeps versions, 第N号, ports, spaced year ranges and dotted dates, and still hides the rest', () => {
  for (const text of ['Python 3.12.10', '第 12345 号公告', '第12345号公告', '端口 65535', 'port 8080', '2020 - 2024 年', '2020 ~ 24 年', '2026.10.19', '2026.10.19-2026.10.25 周报', '升级到 10.0.190 版本']) {
    assert.equal(desensitizeText(text), text, text);
  }
  assert.equal(desensitizeText('Python 3.12.10 订单 1234567'), 'Python 3.12.10 订单 [数字]');
  assert.equal(desensitizeText('第 13812345678 号'), '第 [手机号] 号');
  assert.equal(desensitizeText('加我 12345678 吧'), '加我 [数字] 吧');
  assert.equal(desensitizeText('加我 138.0013.8000 吧'), '加我 [数字] 吧');
  assert.equal(desensitizeText('Python 3.12.10 QQ 12345678'), 'Python 3.12.10 QQ[QQ号]');
});

// #1267 follow-up (QA round). Every number below is made up.
test('QA 1/2: version, port, 第N号 and dotted-date exemptions need no account cue before them', () => {
  for (const text of ['1.2.3', 'Python 3.12.10', '端口 :8080', 'port 8080', '第3号', '2026.10.28', '2020-2024', '2020 - 2024 年']) {
    assert.equal(desensitizeText(text), text, text);
  }
  assert.equal(desensitizeText('QQ 端口 8080 2026.10.19'), 'QQ 端口 8080 [数字]');
  assert.equal(desensitizeText('微信 第12345号'), '微信 第[数字]号');
  assert.equal(desensitizeText('微信 2020 - 2024 年'), '[数字] 年');
  assert.equal(desensitizeText('qq 3.12.10'), 'qq [数字]');
});

test('QA 2: a 4-group dotted number is an IP or a phone number, not a version', () => {
  assert.equal(desensitizeText('服务器 203.0.113.45 挂了'), '服务器 [数字] 挂了');
  assert.equal(desensitizeText('13.800.138.000'), '[数字]');
  assert.equal(desensitizeText('Python 3.12.10 和 203.0.113.45'), 'Python 3.12.10 和 [数字]');
});

test('QA 3/4: a number cut into version shape and 标签-连字符/下划线-数字 are hidden, plain versions stay', async () => {
  const gateway = await import('../gateway/lib/weekly-picks.js');
  for (const text of ['qq 12.34.56 7890', '微信 12.34.56 7890', 'QQ-2020-2024', 'QQ_2015-2012', '微信-2020-2024', 'wx_2020-2024', 'vx-2020~2024']) {
    assert.equal(looksPrivate(text), true, text);
    assert.equal(gateway.looksPrivate(text), true, text);
    assert.ok(!/\d{4}/.test(desensitizeText(text)), text);
    assert.ok(!/\d{4}/.test(cleanGapText(`${text} 简历`, 60)), text);
  }
  assert.equal(desensitizeText('qq 12.34.56 7890'), 'QQ[QQ号]');
  for (const text of ['QQ 9.0.8 更新', '微信 8.0.50 更新', 'QQ-9.0.8', '微信-2020 年', '2020-2024 校招']) {
    assert.equal(looksPrivate(text), false, text);
    assert.equal(gateway.looksPrivate(text), false, text);
  }
});

test('QA 5: 手机, 薇信, 群号, 账号, uin and Q<零宽>Q are account cues', async () => {
  const gateway = await import('../gateway/lib/weekly-picks.js');
  for (const text of ['手机 12345678', '薇信：12345678', '群号 123456', '账号：123456', 'uin 123456', 'uin=123456', 'Q​Q 12345678', 'Q​‍Q：12345678', 'q⁠q 12345678']) {
    assert.equal(looksPrivate(text), true, text);
    assert.equal(gateway.looksPrivate(text), true, text);
    assert.ok(!/\d{5}/.test(desensitizeText(text)), text);
    assert.ok(!/\d{5}/.test(redactPhrase(`${text} 简历`) ?? ''), text);

  }
  for (const text of ['手机 2020 年销量', '账号 2020 年', 'uint8 数组', '手机 5G 版本 1.2.3', '群号 abc']) {
    assert.equal(looksPrivate(text), false, text);
    assert.equal(gateway.looksPrivate(text), false, text);
    assert.equal(desensitizeText(text), text, text);
  }
});

// #1271: the cue window of desensitizeText is only the digits attached to the cue; a year range after a bare 手机 / 电话 + 年 is a year.
test('#1271: a cue that is not attached to the digits does not mask a date or year range', () => {
  assert.equal(desensitizeText('QQ 群里 2020-2024 年'), 'QQ 群里 2020-2024 年');
  assert.equal(desensitizeText('微信小程序 2026-10-19 发布'), '微信小程序 2026-10-19 发布');
  assert.equal(desensitizeText('QQ 空间 2026.10.19 改版'), 'QQ 空间 2026.10.19 改版');
});

test('#1271: digits attached to a cue are still masked, separators and all', () => {
  for (const text of ['QQ 2020-2024', 'QQ：2026-10-19', '微信 2020-2024', '微信 2020 - 2024 年', '微信：2026.10.19', 'wx_2020-2024', '手机号 2020-2024', '电话 2020-2024', '群号 2020-2024']) {
    assert.match(desensitizeText(text), /\[(?:数字|QQ号)\]/, text);
    assert.doesNotMatch(desensitizeText(text), /2020|2026/, text);
  }
  assert.equal(desensitizeText('微信 2020 - 2024 年'), '[数字] 年');
  assert.match(desensitizeText('加我QQ 123456789'), /\[QQ号\]/);
  assert.equal(desensitizeText('微信 13812345678'), '微信 [手机号]');
});

test('#1271: 手机 / 电话 + year range + 年 is a sentence about years; 手机号 / 微信 and a range without 年 stay private', () => {
  assert.equal(desensitizeText('手机 2020-2024 年销量'), '手机 2020-2024 年销量');
  assert.equal(desensitizeText('电话 2020~2024 年的变化'), '电话 2020~2024 年的变化');
  assert.ok(redactPhrase('手机 2020-2024 年销量')?.includes('2020-2024 年销量'));
  assert.equal(looksPrivate('手机 2020-2024 年销量'), false);
  for (const text of ['手机号 2020-2024 年', '手机号码 2020-2024', '手机 2020-2024', '电话 2020-2024', '微信 2020-2024 年', '手机 13812345678 年']) {
    assert.equal(looksPrivate(text), true, text);
  }
});

// #1271 follow-up: . / and full-width ＝ also count as separators between a cue and its digits; 号号 is a doubled 号.
const CUE_WRITTEN = ['QQ/2020-2024', 'QQ.2026-10-19', 'QQ＝2020~2024', '微信.2026-10-19', '手机/2020-2024', 'QQ号码＝2026-10-19', 'QQ号号是2026-10-19', '加Q账号：2026-10-19'];
test('#1271: a cue joined to its digits by . / ＝ or a doubled 号 masks them, server and public page alike', async () => {
  const gateway = await import('../gateway/lib/weekly-picks.js');
  for (const text of CUE_WRITTEN) {
    assert.doesNotMatch(desensitizeText(text), /2020|2026|10-19/, text);
    assert.match(desensitizeText(text), /\[(?:数字|QQ号)\]/, text);
    assert.equal(looksPrivate(text), true, text);
    assert.equal(gateway.looksPrivate(text), true, text);
    assert.equal(maskPrivate(text.normalize('NFKC'), '*').includes('20'), false, text);
  }
});

test('#1271: not over-masked: plain dates, versions, a range without a cue, 手机 + range + 年 in all three places', async () => {
  const gateway = await import('../gateway/lib/weekly-picks.js');
  for (const text of ['版本 3.12.10 发布', 'Python 3.12.10']) assert.equal(desensitizeText(text), text, text);
  for (const text of ['2026-10-19 发布', '2020-2024 年销量', '2020~2024 年的变化', '10月19日-10月25日 面经', '手机 2020-2024 年销量', '电话 2020~2024 年的变化', 'QQ 9.0.8 更新了']) {
    assert.equal(looksPrivate(text), false, text);
    assert.equal(gateway.looksPrivate(text), false, text);
    assert.equal(desensitizeText(text), text, text);
  }
});

test('desensitizeText: 敏感信息屏蔽与短数字放行', () => {
  const cases: Array<[string, RegExp, string]> = [
    ['我手机号是13812345678，晚点联系', /\[手机号\]/, '手机号应被屏蔽'],
    ['加我qq 123456789', /\[QQ号\]/, 'QQ 号应被屏蔽'],
    ['订单号 987654321 麻烦查一下', /\[数字\]/, '长数字串应被屏蔽（启发式，已知会误伤订单号类内容）'],
    ['联系我 alice@example.com 就行', /alice@example\.com/, 'example 邮箱按现有规则保留'],
    ['我的邮箱是 real@gmail.com', /\[邮箱\]/, '非 example 邮箱应被屏蔽'],
    ['my key is sk-ant-abc123def456ghi789jkl', /\[凭证\]/, '凭证应被屏蔽'],
    ['路径是 /Users/example/dev/qqbot/config.json', /\[内部路径\]/, '内部路径应被屏蔽'],
    ['今天天气不错，大家吃了吗', /今天天气不错，大家吃了吗/, '正常文本应原样保留'],
  ];
  for (const [input, expectRe, label] of cases) {
    const out = desensitizeText(input);
    assert.match(out, expectRe, `${label}: got "${out}"`);
  }
  const short = desensitizeText('2026年我们群成立3周年，第5次线下活动');
  assert.doesNotMatch(short, /\[数字\]/);
});

test('credential availability questions do not fabricate an assignment at 是 in 是否', () => {
  for (const text of ['token是否提供尚不清楚', 'API key 是否提供尚不清楚', '密码是否需要重置', '验证码是否发送成功尚不清楚']) {
    assert.equal(publicRisk(text), null, text);
  }
});

test('actual assignments and candidate credential values remain blocked', () => {
  for (const text of ['token是abc123', 'token为abc123', 'token=abc123', 'token: abc123', '密码是中文密码', 'token是否为abc123', 'token是否是abc123', 'API key 是否为 abc123', '验证码：123456', 'token是否提供？sk-abcdefghijklmnop']) {
    assert.equal(publicRisk(text), 'credential', text);
  }
});
