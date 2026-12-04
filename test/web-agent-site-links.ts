import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relativizeSiteLinks, sitePathOf } from '../src/web-agent/site-links.js';
import { formatHits as edgeFormatHits } from '../src/web-agent/edge-search.js';
import { WEB_SYSTEM } from '../src/web-agent/edge-ask.js';

// #1269
test('absolute links to the production host in the body become site-relative', () => {
  const text = '例子一，出处：https://site.example/qa/693f0f8b-memory。\n例子二（见 [记忆压缩](https://site.example/qa/014c0677-x)）；答案 https://site.example/entries?id=e5900446-aaaa。';
  assert.equal(relativizeSiteLinks(text),
    '例子一，出处：[/qa/693f0f8b-memory](/qa/693f0f8b-memory)。\n例子二（见 [记忆压缩](/qa/014c0677-x)）；答案 /entries?id=e5900446-aaaa。');
});

test('a /qa/ link without an id is dropped, keeping the label', () => {
  assert.equal(relativizeSiteLinks('结论如下。出处：https://site.example/qa/'), '结论如下。');
  assert.equal(relativizeSiteLinks('见 [这条](https://site.example/qa/) 和 [那条](/qa)'), '见 这条 和 那条');
  assert.equal(relativizeSiteLinks('结论 出处：/qa/ 之后'), '结论 之后');
});

test('a URL followed directly by CJK text keeps that text intact', () => {
  assert.equal(relativizeSiteLinks('详见https://site.example/qa/693f0f8b-memory这条回答，以及https://site.example/entries?id=e1。'),
    '详见/qa/693f0f8b-memory这条回答，以及/entries?id=e1。');
});

test('inline code and autolinks keep their delimiters', () => {
  assert.equal(relativizeSiteLinks('用 `https://site.example/qa/693f0f8b-x` 打开'), '用 `/qa/693f0f8b-x` 打开');
  assert.equal(relativizeSiteLinks('见 <https://site.example/qa/693f0f8b-x> 即可'), '见 [/qa/693f0f8b-x](/qa/693f0f8b-x) 即可');
  assert.equal(relativizeSiteLinks('见 <https://site.example/qa/> 即可'), '见 即可');
});

test('plain-text mentions of /qa/ stay; only id-less links go, without double spaces', () => {
  assert.equal(relativizeSiteLinks('可以看「/qa/ 页面」和 `/qa/` 列表'), '可以看「/qa/ 页面」和 `/qa/` 列表');
  assert.equal(relativizeSiteLinks('见 https://site.example/qa/ 页面'), '见 页面');
  assert.equal(relativizeSiteLinks('见[这条](https://site.example/qa/)页面'), '见这条页面');
});

test('a bare 出处 URL becomes a clickable relative markdown link', () => {
  assert.equal(relativizeSiteLinks('出处：https://site.example/qa/693f0f8b-x'), '出处：[/qa/693f0f8b-x](/qa/693f0f8b-x)');
  assert.equal(relativizeSiteLinks('出处：<https://site.example/qa/693f0f8b-x>'), '出处：[/qa/693f0f8b-x](/qa/693f0f8b-x)');
});

test('configured hosts are rewritten, other hosts and relative links are left alone', () => {
  const t = '[a](https://stg.example.org/qa/1111aaaa-x) [b](https://other.example.com/qa/1111aaaa-x) [c](/qa/2222bbbb-y) https://site.example/entries';
  assert.equal(relativizeSiteLinks(t, ['stg.example.org']),
    '[a](/qa/1111aaaa-x) [b](https://other.example.com/qa/1111aaaa-x) [c](/qa/2222bbbb-y) /entries');
});

test('tool and context text shows the model a site path, never a host', () => {
  const url = 'https://site.example/qa/693f0f8b-memory';
  assert.equal(sitePathOf(url), '/qa/693f0f8b-memory');
  assert.equal(sitePathOf('/entries?id=abc'), '/entries?id=abc');
  const hits = {
    entries: [{ id: 'e1', title: 't', conclusion: 'c', points: [], asOf: '2026-10-01', mayExpire: false, url: 'https://site.example/entries?id=e1' }],
    qa: [{ id: 'q1', question: 'q', answer: 'a', date: '2026-10-01', url }],
  };
  for (const out of [edgeFormatHits(hits)]) {
    assert.ok(!out.includes('site.example'), out);
    assert.match(out, /链接：\/entries\?id=e1/);
    assert.match(out, /链接：\/qa\/693f0f8b-memory/);
  }
});

test('the system prompt tells the model to copy site paths only', () => {
  assert.match(WEB_SYSTEM, /不要加域名/);
});

test('#1276: a bold-wrapped 出处 keeps its closing **', () => {
  assert.equal(relativizeSiteLinks('**出处：https://site.example/qa/693f0f8b-x**'), '**出处：[/qa/693f0f8b-x](/qa/693f0f8b-x)**');
  assert.equal(relativizeSiteLinks('**https://site.example/qa/693f0f8b-x** 见'), '**/qa/693f0f8b-x** 见');
});

test('#1276: 出处 inside inline code is not turned into a link or dropped', () => {
  assert.equal(relativizeSiteLinks('写成 `出处：https://site.example/qa/693f0f8b-x` 即可'), '写成 `出处：/qa/693f0f8b-x` 即可');
  assert.equal(relativizeSiteLinks('写成 `出处：/qa/` 即可'), '写成 `出处：/qa/` 即可');
  assert.equal(relativizeSiteLinks('`a` 出处：https://site.example/qa/693f0f8b-x'), '`a` 出处：[/qa/693f0f8b-x](/qa/693f0f8b-x)');
});

test('#1276: lookalike-host links are left untouched', () => {
  for (const t of ['<https://site.example.other.com/qa/693f0f8b-x>', '出处：https://site.example.other.com/qa/693f0f8b-x', 'https://site.example.funny.com/qa/x']) {
    assert.equal(relativizeSiteLinks(t), t);
  }
});

const ID = '/qa/a1b2c3d4-x';
const ABS = `https://site.example${ID}`;

test('#1279: a bold or underlined 出处 with no id is dropped whole, no lone markers left', () => {
  assert.equal(relativizeSiteLinks('**出处：https://site.example/qa/**'), '');
  assert.equal(relativizeSiteLinks('__出处：https://site.example/qa/__'), '');
  assert.equal(relativizeSiteLinks('答案。**出处**：https://site.example/qa/'), '答案。');
  assert.equal(relativizeSiteLinks('答案。**出处：** https://site.example/qa/'), '答案。');
});

test('#1279: __出处：URL__ keeps the closing __ outside the link', () => {
  assert.equal(relativizeSiteLinks(`__出处：${ABS}__`), `__出处：[${ID}](${ID})__`);
  assert.equal(relativizeSiteLinks('__出处：https://site.example/qa/a_b__c__'), '__出处：[/qa/a_b__c](/qa/a_b__c)__');
  assert.equal(relativizeSiteLinks(`出处：${ABS}__x`), `出处：[${ID}__x](${ID}__x)`);
});

test('#1279: **出处**：URL and **出处：** URL become clickable like the plain form', () => {
  const link = `[${ID}](${ID})`;
  assert.equal(relativizeSiteLinks(`**出处**：${ABS}`), `**出处**：${link}`);
  assert.equal(relativizeSiteLinks(`**出处：** ${ABS}`), `**出处：** ${link}`);
  assert.equal(relativizeSiteLinks(`__出处__：${ABS}`), `__出处__：${link}`);
});

test('#1279: angle-bracket URLs in inline code keep their <', () => {
  assert.equal(relativizeSiteLinks(`\`<${ABS}>\``), `\`<${ID}>\``);
});

test('#1279: id-less absolute URLs in code are left untouched along with 出处：', () => {
  for (const t of ['`出处：https://site.example/qa/`', '`https://site.example/qa/`', '```\n出处：https://site.example/qa/\n```']) {
    assert.equal(relativizeSiteLinks(t), t);
  }
});

test('#1279: source lines in fenced code blocks are not turned into links', () => {
  assert.equal(relativizeSiteLinks(`\`\`\`\n出处：${ABS}\n<${ABS}>\n\`\`\`\n出处：${ABS}`),
    `\`\`\`\n出处：${ID}\n<${ID}>\n\`\`\`\n出处：[${ID}](${ID})`);
  assert.equal(relativizeSiteLinks(`~~~md\n**出处：${ABS}**\n~~~`), `~~~md\n**出处：${ID}**\n~~~`);
  // an unclosed fence runs to the end; a closed one does not swallow the text after it
  assert.equal(relativizeSiteLinks(`\`\`\`\n出处：${ABS}`), `\`\`\`\n出处：${ID}`);
});

// #1307
const ENC = '/qa/0714a575-%E6%A0%A1%E5%87%86%E8%AF%84%E6%B5%8B';
const DEC = '/qa/0714a575-校准评测';

test('a bare relative 出处 path is left as written for the dashboard to link', () => {
  assert.equal(relativizeSiteLinks(`结论。出处：${ENC}`), `结论。出处：${ENC}`);
  assert.equal(relativizeSiteLinks('出处：/entries?id=e5900446-aaaa'), '出处：/entries?id=e5900446-aaaa');
  assert.equal(relativizeSiteLinks('出处：/qa/0714a575-%E6%A0'), '出处：/qa/0714a575-%E6%A0');
});

// #1328: the server no longer builds a markdown link around a bare path, so nothing is glued to fullwidth punctuation or to a second path.
test('#1328: relativizeSiteLinks does not wrap a bare 出处 path with the text after it', () => {
  assert.equal(relativizeSiteLinks('出处：/qa/0a1b2c3d》后文'), '出处：/qa/0a1b2c3d》后文');
  assert.equal(relativizeSiteLinks('出处：/qa/0a1b2c3d：后文'), '出处：/qa/0a1b2c3d：后文');
  assert.equal(relativizeSiteLinks('出处：/qa/a/qa/b'), '出处：/qa/a/qa/b');
});

test('#1328: an absolute URL stops at quotes, ellipsis and dashes, and at a second glued URL', () => {
  for (const c of '“”‘’…—') {
    assert.equal(relativizeSiteLinks(`出处：https://site.example/qa/0a1b2c3d${c}后文`), `出处：[/qa/0a1b2c3d](/qa/0a1b2c3d)${c}后文`, c);
  }
  assert.equal(relativizeSiteLinks('出处：https://site.example/qa/0a1b2c3d》后文'), '出处：[/qa/0a1b2c3d](/qa/0a1b2c3d)》后文');
  assert.equal(relativizeSiteLinks('见https://site.example/qa/aaaa1111https://site.example/qa/bbbb2222好'), '见/qa/aaaa1111/qa/bbbb2222好');
  assert.equal(relativizeSiteLinks('出处：https://site.example/qa/aaaa1111 https://site.example/qa/bbbb2222'), '出处：[/qa/aaaa1111](/qa/aaaa1111) /qa/bbbb2222');
  assert.equal(relativizeSiteLinks('见https://site.example/qa/aaaa1111!后文'), '见/qa/aaaa1111!后文');
});

test('an encoded path as its own link label is shown decoded', () => {
  assert.equal(relativizeSiteLinks(`出处：[${ENC}](${ENC})`), `出处：[${DEC}](${ENC})`);
  assert.equal(relativizeSiteLinks('见 [标题](/qa/0714a575-%E6%A0%A1)'), '见 [标题](/qa/0714a575-%E6%A0%A1)');
});

test('paths that are not a 出处 stay plain text; code and existing links are untouched', () => {
  assert.equal(relativizeSiteLinks(`可以打开 ${ENC} 看看`), `可以打开 ${ENC} 看看`);
  assert.equal(relativizeSiteLinks('出处：`' + ENC + '`'), '出处：`' + ENC + '`');
  assert.equal(relativizeSiteLinks('```\n出处：' + ENC + '\n```'), '```\n出处：' + ENC + '\n```');
  assert.equal(relativizeSiteLinks('出处：https://example.com/a/%E6'), '出处：https://example.com/a/%E6');
  assert.equal(relativizeSiteLinks('出处：/qa/'), '');
});
