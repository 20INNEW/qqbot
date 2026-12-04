import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import worker from "../worker/index.js";
import { applyQaDocument, qaDescription, qaPublicText, qaTitle, stripReplyPrefix } from "../lib/qa-document.js";
import { qaCanonicalPath } from "../lib/qa-permalink.js";
import { ROBOTS } from "../lib/site-files.js";

const HOST = "qq.example";
const ID = "0123456789abcdef01234567";
const CODE = ID.slice(0, 8);
const QUESTION = "缓存怎么失效？邮箱 person@example.com，QQ号 80861001";
const ANSWER = "给键设置过期时间。另写 a@b.co 和 909090909 都不该出现。";
const SPEAKER = "群友7";
const PATH = qaCanonicalPath(CODE, QUESTION);
const SHELL = `<!doctype html><html><head>
<meta name="description" content="generic" />
<meta property="og:type" content="website" />
<meta property="og:title" content="generic title" />
<meta property="og:description" content="generic desc" />
<title>generic title</title>
</head><body><div id="root"></div></body></html>`;

function assets(files = { "/index.html": SHELL, "/robots.txt": "User-agent: *\nDisallow: /\n" }) {
  return { fetch: async (req) => { const body = files[new URL(req.url).pathname]; return body === undefined ? new Response("missing", { status: 404 }) : new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }); } };
}
const env = (over = {}) => ({ ALLOWED_HOSTS: HOST, PUBLIC_SITE_URL: "https://jiajia.example/", ASSETS: assets(), ...over });
const req = (path, init = {}) => new Request(`https://${HOST}${path}`, init);

function item(over = {}) {
  return { kind: "qa", id: ID, code: CODE, path: PATH, question: { speaker: SPEAKER, text: QUESTION }, answer: { speaker: "bot", text: ANSWER }, ...over };
}

function payload(over = {}) {
  return JSON.stringify({ items: [item(over)] });
}

async function page(path, { staging = false, body = payload(), status = 200, envOver = {}, init = {} } = {}) {
  const calls = [];
  const dispatch = async (request) => {
    calls.push({ url: request.url, headers: request.headers });
    const u = new URL(request.url);
    if (u.pathname === "/api/public/conversations") {
      return new Response(body, { status, headers: { "content-type": "application/json" } });
    }
    return new Response("no", { status: 500 });
  };
  const res = await worker.fetch(req(path, init), env({ ...(staging ? { ROBOTS_NOINDEX: "1" } : {}), ...envOver }), undefined, { dispatch });
  return { res, html: await res.text(), calls };
}

test("public text drops contacts; the canonical path stays qaCanonicalPath", () => {
  assert.equal(qaPublicText("mail me person@example.com or QQ 10001"), "mail me or");
  assert.equal(qaPublicText("手机 13800138000"), "手机");
  assert.equal(qaDescription("问".repeat(80), "答".repeat(80)).endsWith("…"), true);
  assert.equal(qaTitle("  "), "原始讨论 · 夹夹");
  assert.equal(qaTitle(QUESTION), "缓存怎么失效？邮箱 · 夹夹");
  assert.ok(!qaTitle(QUESTION).includes(SPEAKER));
  assert.ok(!qaDescription(QUESTION, ANSWER).includes("example.com"));
  assert.ok(!qaDescription(QUESTION, ANSWER).includes("80861001"));
  assert.match(PATH, new RegExp(`^/qa/${CODE}-`));
  assert.notEqual(PATH, `/qa/${ID}-缓存怎么失效-邮箱`);
  assert.equal(qaCanonicalPath(CODE, QUESTION), PATH);
});

test("an answer prefix keeps the alias and drops the parenthesized account", async () => {
  const question = "缓存怎么失效？";
  const answer = "回复 群友 7（80861001）：看图。";
  const canonical = qaCanonicalPath(CODE, question);
  const { html } = await page(canonical, {
    canonical,
    body: JSON.stringify({ items: [{ kind: "qa", id: ID, code: CODE, path: canonical, question: { text: question }, answer: { text: answer } }] }),
  });
  assert.equal(html.includes("80861001"), false);
  assert.equal(html.includes("（）"), false);
  assert.equal(html.includes("()"), false);
  // 引用前缀不进正文（#1368）；description 由 #1352 处理，这里只看 <article>。
  assert.equal(html.match(/<article[\s\S]*<\/article>/)[0].includes("群友 7"), false);
  assert.match(html, /看图/);
});

test("a bare dotted number in a question or answer is redacted on /qa, an arXiv-context id stays (#1604)", async () => {
  const question = "这篇 2301.12345 很有名吗？联系 2301.12345v2";
  const answer = "编号 2301.12345，我的号是 2301.12345。参见 arXiv:2609.29204。";
  const canonical = qaCanonicalPath(CODE, question);
  assert.equal(canonical.includes("2301"), false);
  const { html, res } = await page(canonical, {
    canonical,
    body: JSON.stringify({ items: [{ kind: "qa", id: ID, code: CODE, path: canonical, question: { text: question }, answer: { text: answer } }] }),
  });
  assert.equal(res.status, 200);
  assert.equal(html.includes("2301.12345"), false, html.match(/.{40}2301\.12345.{20}/)?.[0]);
  assert.ok(html.includes("arXiv:2609.29204"));
});

test("a question that is only a QQ number leaves that number out of the slug and the page", async () => {
  const question = "QQ 80861001";
  const canonical = qaCanonicalPath(CODE, question);
  assert.equal(canonical.includes("80861001"), false);
  assert.equal(canonical, `/qa/${CODE}-wenda`);
  const { html, res } = await page(canonical, {
    canonical,
    body: JSON.stringify({ items: [{ kind: "qa", id: ID, code: CODE, path: canonical, question: { text: question }, answer: { text: "用过期时间。" } }] }),
  });
  assert.equal(res.status, 200);
  assert.match(html, new RegExp(`rel="canonical" href="https://jiajia\\.example${canonical.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
  assert.match(html, /<title>原始讨论 · 夹夹<\/title>/);
  assert.match(html, /<h1[^>]*>问答<\/h1>/);
  assert.equal(html.includes("80861001"), false);
});

test("the canonical page HTML has title, description, Open Graph and the answer", async () => {
  const { res, html, calls } = await page(PATH);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/html/);
  const href = `https://jiajia.example${PATH}`;
  assert.equal(html.match(/<title>/g).length, 1);
  assert.match(html, /<title>缓存怎么失效？邮箱 · 夹夹<\/title>/);
  assert.match(html, /name="description" content="问：缓存怎么失效？邮箱 答：给键设置过期时间。另写 和 都不该出现。"/);
  assert.equal(html.match(/rel="canonical"/g).length, 1);
  assert.match(html, new RegExp(`rel="canonical" href="${href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
  assert.match(html, new RegExp(`property="og:url" content="${href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
  assert.match(html, /property="og:title" content="缓存怎么失效？邮箱 · 夹夹"/);
  assert.match(html, /property="og:description" content="问：缓存怎么失效？邮箱 答：给键设置过期时间/);
  assert.match(html, /property="og:type" content="article"/);
  assert.match(html, /<h1[^>]*>缓存怎么失效？邮箱<\/h1>/);
  assert.match(html, /<p>给键设置过期时间。另写 和 都不该出现。<\/p>/);
  assert.equal(html.match(/name="description"/g).length, 1);
  assert.doesNotMatch(html, /generic/);
  for (const secret of ["person@example.com", "a@b.co", "80861001", "909090909", SPEAKER]) assert.equal(html.includes(secret), false, secret);
  assert.doesNotMatch(html, /name="robots"/);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).pathname + new URL(calls[0].url).search, `/api/public/conversations?id=${CODE}`);
  for (const call of calls) {
    assert.equal(call.headers.get("cookie"), null);
  }
});

test("short-code addresses 301 to qaCanonicalPath and do not repeat the article", async () => {
  for (const path of [`/qa/${CODE}-wrong`, `/qa/${CODE}`, `${PATH}?utm_source=x`]) {
    const { res, html, calls } = await page(path);
    assert.equal(res.status, 301, path);
    assert.equal(res.headers.get("location"), PATH, path);
    assert.equal(html.includes("qa-ssr"), false, path);
    assert.equal(calls.length, 1, path);
  }
});

test("canonical uses this request's origin when PUBLIC_SITE_URL is missing or not a bare https origin", async () => {
  for (const site of ["", "https://jiajia.example/sub", "http://jiajia.example"]) {
    const { html } = await page(PATH, { envOver: { PUBLIC_SITE_URL: site } });
    assert.match(html, new RegExp(`rel="canonical" href="https://${HOST}${PATH.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`), site || "(unset)");
    assert.doesNotMatch(html, /jiajia\.example/, site || "(unset)");
  }
  const plain = await page(PATH, { envOver: { PUBLIC_SITE_URL: undefined } });
  assert.match(plain.html, new RegExp(`rel="canonical" href="https://${HOST}${PATH.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
});

test("an http request keeps the path relative instead of publishing an http canonical", async () => {
  const dispatch = async () => new Response(payload(), { status: 200, headers: { "content-type": "application/json" } });
  const res = await worker.fetch(new Request(`http://${HOST}${PATH}`), env({ PUBLIC_SITE_URL: "" }), undefined, { dispatch });
  const html = await res.text();
  assert.match(html, new RegExp(`rel="canonical" href="${PATH.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
  assert.doesNotMatch(html, /http:\/\//);
});

test("staging QA HTML is noindex; staging robots.txt blocks everything", async () => {
  const { html, res } = await page(PATH, { staging: true });
  assert.match(html, /name="robots" content="noindex, nofollow"/);
  assert.match(html, /<h1[^>]*>缓存怎么失效？邮箱<\/h1>/);
  assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
  const staging = env({ ROBOTS_NOINDEX: "1" });
  const robots = await worker.fetch(req("/robots.txt"), staging);
  assert.equal(robots.status, 200);
  assert.equal(await robots.text(), "User-agent: *\nDisallow: /\n");
  assert.match(robots.headers.get("content-type"), /^text\/plain/);
  const prod = await worker.fetch(req("/robots.txt"), env());
  assert.equal(await prod.text(), `${ROBOTS}\nSitemap: https://jiajia.example/sitemap.xml\n`);
  assert.equal(prod.headers.get("x-robots-tag"), null);
  assert.equal(robots.headers.get("x-robots-tag"), "noindex, nofollow");
});

test("a list, a miss, a mismatched path, or a failed read stays the shell", async () => {
  let calls = 0;
  const dispatch = async () => { calls += 1; throw new Error("down"); };
  // #1365: the list itself reads the public API once; a failed read is the shell, 200.
  const list = await worker.fetch(req("/discussions"), env(), undefined, { dispatch });
  assert.equal(await list.text(), SHELL);
  assert.equal(list.status, 200);
  assert.equal(calls, 1);
  calls = 0;
  const filtered = await worker.fetch(req(`/discussions?id=${ID}&q=1`), env(), undefined, { dispatch });
  assert.equal(await filtered.text(), SHELL);
  assert.equal(filtered.headers.get("location"), null);
  assert.equal(calls, 0);
  // #794: /entries?id= is an answer now. #1695: a failed lookup is 503, not the cacheable shell.
  const other = await worker.fetch(req(`/entries?id=${ID}`), env(), undefined, { dispatch });
  assert.equal(other.status, 503);
  assert.equal(await other.text(), "答案暂时不可用");
  assert.equal(other.headers.get("cache-control"), "no-store");
  assert.equal(calls, 1);

  const missed = await page(PATH, { status: 404, body: "{}" });
  assert.equal(missed.res.status, 404);
  assert.match(missed.html, /<title>generic title<\/title>/);
  assert.doesNotMatch(missed.html, /qa-ssr/);
  assert.doesNotMatch(missed.html, /jiajia\.example/);

  const wrong = await page(PATH, { body: payload({ code: "abcdef12", path: qaCanonicalPath("abcdef12", QUESTION) }) });
  assert.doesNotMatch(wrong.html, /qa-ssr/);
  const drifted = await page(PATH, { body: payload({ path: `${PATH}-extra` }) });
  assert.doesNotMatch(drifted.html, /qa-ssr/);

  const authed = await page(PATH, { init: { headers: { cookie: "qb_dash=s3cret", "x-qqbot-gateway-key": "forged" } } });
  for (const call of authed.calls) {
    assert.equal(call.headers.get("cookie"), null);
    assert.equal(call.headers.get("x-qqbot-gateway-key"), null);
  }
  assert.equal(authed.html.includes("s3cret"), false);
});

test("the public reader is the only upstream for the article, and markup stays text", async () => {
  const hostile = "<script>alert(1)</script>缓存";
  const canonical = qaCanonicalPath(CODE, hostile);
  const { html, calls } = await page(canonical, {
    body: JSON.stringify({ items: [{ kind: "qa", id: ID, code: CODE, path: canonical, question: { speaker: SPEAKER, text: hostile }, answer: { text: "安全回答" } }] }),
  });
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;缓存/);
  assert.match(html, /<p>安全回答<\/p>/);
  assert.equal(new URL(calls[0].url).pathname + new URL(calls[0].url).search, `/api/public/conversations?id=${CODE}`);
  assert.equal(html.includes(SPEAKER), false);
});

test("an oversized public body does not become the page", async () => {
  const { html } = await page(PATH, { status: 200, body: payload(), envOver: {} });
  assert.match(html, /qa-ssr/);
  const big = JSON.stringify({ items: [item({ answer: { speaker: "bot", text: "答".repeat(QA_TOO_BIG) } })] });
  const dispatch = async () => new Response(big, { status: 200, headers: { "content-type": "application/json" } });
  const res = await worker.fetch(req(PATH), env(), undefined, { dispatch });
  const text = await res.text();
  assert.doesNotMatch(text, /qa-ssr/);
  assert.match(text, /generic title/);
});

const QA_TOO_BIG = 256 * 1024 + 1;

test("the built shell keeps one title and one description, and gains the article", () => {
  const shell = fs.readFileSync(new URL("../../dashboard-ui/index.html", import.meta.url), "utf8");
  const href = `https://jiajia.example${qaCanonicalPath(CODE, "缓存怎么失效")}`;
  const html = applyQaDocument(shell, { title: qaTitle("缓存怎么失效"), description: qaDescription("缓存怎么失效", "给键过期"), canonical: href, article: `<article id="qa-ssr"><h1>缓存怎么失效</h1><p>给键过期</p></article>`, noindex: false });
  assert.equal(html.match(/<title>/g).length, 1);
  assert.equal(html.match(/name="description"/g).length, 1);
  assert.equal(html.match(/property="og:title"/g).length, 1);
  assert.equal(html.match(/rel="canonical"/g).length, 1);
  assert.match(html, /<title>缓存怎么失效 · 夹夹<\/title>/);
  assert.doesNotMatch(html, /群聊公开精选/);
  assert.match(html, /<div id="root"><article id="qa-ssr"><h1>缓存怎么失效<\/h1><p>给键过期<\/p><\/article><\/div>/);
  assert.match(html, /property="og:image"/);
});

// #1337：标题不在句中硬切，描述写成「问：… 答：…」并去掉「回复 群友」前缀。
const LONG_Q = "workbuddy 最近的产品趋势是什么？我看有人说它要做 AI 原生的 office 产品，真的假的，想听听大家怎么看";

test("title takes the first sentence of the question instead of cutting mid-sentence", () => {
  assert.equal(qaTitle(LONG_Q), "workbuddy 最近的产品趋势是什么？ · 夹夹");
  // 第一句太短时并上下一句，装不下就停。
  assert.equal(qaTitle("怎么办？缓存一直不失效，重启也没用"), "怎么办？缓存一直不失效，重启也没用 · 夹夹");
  // 英文小数点不当句号。
  assert.equal(qaTitle("Node 22.3 的 fetch 能设置超时吗？"), "Node 22.3 的 fetch 能设置超时吗？ · 夹夹");
});

test("a long first sentence is cut at a punctuation or word boundary and ends in an ellipsis", () => {
  const withComma = "workbuddy 是不是要做 AI 原生的 office 产品，我看有人这么说，想听听大家怎么看这件事情呢";
  const t1 = qaTitle(withComma);
  assert.match(t1, /…\s·\s夹夹$/);
  assert.ok(!/office 产$/.test(t1.replace(/…\s·\s夹夹$/, "")), t1);
  assert.ok([...t1.replace(" · 夹夹", "")].length <= 41);
  const english = "how do I configure the worker cache invalidation policy for staging environments today";
  const t2 = qaTitle(english).replace(" · 夹夹", "");
  assert.match(t2, /…$/);
  assert.ok(english.startsWith(t2.slice(0, -1)), t2);
  assert.match(english.slice(t2.length - 1), /^\s/, "cut lands on a word boundary");
  // 没有任何断点才硬切，仍以省略号收尾。
  assert.equal(qaTitle("问".repeat(60)), `${"问".repeat(40)}… · 夹夹`);
  assert.equal(qaTitle("  "), "原始讨论 · 夹夹");
});

test("title keeps stripping contact details (rule unchanged)", () => {
  const t = qaTitle("我的邮箱 person@example.com 和 QQ 80861001 怎么改密码？");
  assert.ok(!/example|80861001/.test(t), t);
});

test("the reply prefix is removed from the answer, in every spelling", () => {
  assert.equal(stripReplyPrefix("回复 群友 7：看图。"), "看图。");
  assert.equal(stripReplyPrefix("正在回复 群友 7：看图。"), "看图。");
  assert.equal(stripReplyPrefix("**回复 群友 7：** 看图。"), "看图。");
  assert.equal(stripReplyPrefix("回复 群友 1234 “AI 原生 Office 产品是指……”这个方向是对的。"), "这个方向是对的。");
  assert.equal(stripReplyPrefix("回复 群友 1234 “被截断的引用"), "");
  // 不是前缀的句子不动。
  assert.equal(stripReplyPrefix("回复邮件：先看日志。"), "回复邮件：先看日志。");
  assert.equal(stripReplyPrefix("先看日志。回复 群友 7：对。"), "先看日志。回复 群友 7：对。");
  assert.equal(stripReplyPrefix(""), "");
});

test("description is 问 / 答, without the reply prefix, within 160 characters", () => {
  assert.equal(qaDescription("缓存怎么失效？", "回复 群友 7：给键设置过期时间。"), "问：缓存怎么失效？ 答：给键设置过期时间。");
  assert.equal(qaDescription("缓存怎么失效？", "回复 群友 7（80861001）：给键设置过期时间。"), "问：缓存怎么失效？ 答：给键设置过期时间。");
  assert.ok(!qaDescription(LONG_Q, "回复 群友 1234 “AI 原生 Offic”这个方向是对的。").includes("回复"));
  assert.equal(qaDescription("", "回复 群友 7：只有回答。"), "只有回答。");
  assert.equal(qaDescription("只有提问？", ""), "只有提问？");
  assert.equal(qaDescription("", ""), "");
  // 回答只有前缀时不留下「答：」。
  assert.equal(qaDescription("缓存怎么失效？", "回复 群友 7："), "缓存怎么失效？");
  const long = qaDescription("问题很长。".repeat(40), "回复 群友 9：这是回答。".repeat(40));
  assert.ok([...long].length <= 161, String([...long].length));
  assert.match(long, /^问：(问题很长。)+ 答：/);
  assert.match(long, /(。|…)$/);
  // 提问很短时，回答可以用掉剩下的长度。
  const mixed = qaDescription("短问？", "答案一句。".repeat(60));
  assert.ok([...mixed].length > 120 && [...mixed].length <= 161, String([...mixed].length));
  assert.ok(!qaDescription("联系 person@example.com？", "回复 群友 7：QQ 80861001 不该出现。").match(/example|80861001/));
});

test("the page HTML title and description are readable for a long question with a reply-prefixed answer", async () => {
  const answer = "回复 群友 1234：AI 原生 Office 是指文档、表格和对话合在一起。目前只是传闻，没有官方消息。";
  const canonical = qaCanonicalPath(CODE, LONG_Q);
  const { html } = await page(canonical, {
    canonical,
    body: JSON.stringify({ items: [{ kind: "qa", id: ID, code: CODE, path: canonical, question: { text: LONG_Q }, answer: { text: answer } }] }),
  });
  assert.match(html, /<title>workbuddy 最近的产品趋势是什么？ · 夹夹<\/title>/);
  const desc = html.match(/name="description" content="([^"]*)"/)[1];
  assert.match(desc, /^问：workbuddy .* 答：AI 原生 Office 是指/);
  assert.ok(!desc.includes("回复"), desc);
  assert.ok([...desc].length <= 161);
});

test("低信息提问的 /qa/ 页 noindex，标题用回答第一句；普通页面没有 robots（#1338）", async () => {
  const lowQuestion = "看看这个";
  const lowPath = qaCanonicalPath(CODE, lowQuestion);
  const low = await page(lowPath, { body: payload({ path: lowPath, lowInfo: true, question: { speaker: SPEAKER, text: lowQuestion }, answer: { speaker: "bot", text: "这是一份缓存说明。第二句。" } }), canonical: lowPath });
  assert.match(low.html, /name="robots" content="noindex, nofollow"/);
  assert.match(low.html, /<title>这是一份缓存说明。 · 夹夹<\/title>/);
  const normal = await page(PATH);
  assert.doesNotMatch(normal.html, /name="robots"/);
});
