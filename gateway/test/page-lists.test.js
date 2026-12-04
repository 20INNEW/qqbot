// 首页、/entries、/discussions 的服务端正文（#1365）。合成数据，不连真实接口。
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { listPageRequest } from "../worker/page-lists.js";
import { entryCanonicalPath } from "../lib/entry-permalink.js";
import { qaCanonicalPath } from "../lib/qa-permalink.js";

const HOST = "qq.example";
const SHELL = `<!doctype html><html><head>
<meta name="description" content="generic" />
<meta property="og:type" content="website" />
<meta property="og:title" content="generic title" />
<meta property="og:description" content="generic desc" />
<link rel="canonical" href="https://jiajia.example/" />
<title>generic title</title>
</head><body><div id="root"></div></body></html>`;
const assets = { fetch: async (r) => new URL(r.url).pathname === "/index.html" ? new Response(SHELL, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("missing", { status: 404 }) };
const env = (over = {}) => ({ ALLOWED_HOSTS: HOST, PUBLIC_SITE_URL: "https://jiajia.example/", ASSETS: assets, ...over });
const req = (path, init = {}) => new Request(`https://${HOST}${path}`, init);

const id = (n) => `0f1e2d3c-4b5a-4968-8776-6554433221${String(n).padStart(2, "0")}`;
const entry = (n, over = {}) => ({ id: id(n), path: entryCanonicalPath(id(n), `答案标题 ${n} <b>x</b>`), title: `答案标题 ${n} <b>x</b>`, conclusion: `结论 ${n} & 联系 person@example.com 13800138000 QQ号 80861001。`, points: [], ...over });
const qa = (n, over = {}) => {
  const code = `a${String(n).padStart(7, "0")}`;
  const question = `问题 ${n}：缓存怎么失效？`;
  return { kind: "qa", id: `m${n}`, code, path: qaCanonicalPath(code, question), t: "2026-10-01T00:00:00.000Z", question: { text: question }, answer: { text: `回答 ${n}` }, ...over };
};
const topics = [
  { id: "t1", slug: "rag", name: "检索", intro: "切块与召回", entryCount: 3, steps: [] },
  { id: "t2", slug: "empty", name: "空文件夹", intro: "", entryCount: 0, steps: [] },
  { id: "t3", slug: "Bad Slug", name: "坏地址", intro: "", entryCount: 2, steps: [] },
];

/** 公开接口的替身：按路径给数据，记录每次读取。 */
async function visit(path, { init = {}, envOver = {}, entries = [entry(1), entry(2)], total, conversations = [qa(1), qa(2)], convTotal, topicItems = topics, fail = {}, delay = {} } = {}) {
  const calls = [];
  const dispatch = async (request) => {
    const u = new URL(request.url);
    calls.push(u.pathname + u.search);
    if (fail[u.pathname] === "throw") throw new Error("down");
    if (fail[u.pathname]) return new Response("x", { status: fail[u.pathname] });
    if (delay[u.pathname]) await new Promise((r) => setTimeout(r, delay[u.pathname]));
    const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname === "/api/public/entries") return json({ items: entries, total: total ?? entries.length, page: 1, pageSize: 24 });
    if (u.pathname === "/api/public/conversations") return json({ items: conversations, total: convTotal ?? conversations.length, page: 1, pageSize: 20 });
    if (u.pathname === "/api/public/topics") return json({ items: topicItems });
    return new Response("no", { status: 500 });
  };
  const res = await worker.fetch(req(path, init), env(envOver), undefined, { dispatch });
  return { res, html: await res.text(), calls };
}

const h1s = (html) => [...html.matchAll(/<h1\b/g)].length;
const hrefs = (html) => [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]);
/** 可见文字：去掉标签和属性（属性里的短编号、uuid 是地址，不是账号）。 */
const visible = (html) => html.replace(/<head>[\s\S]*<\/head>/, "").replace(/<[^>]+>/g, " ");

test("listPageRequest：只有三个路径，查询串为空或只有合法的 page", () => {
  const ok = (s) => listPageRequest(new URL(`https://x.example${s}`));
  assert.deepEqual(ok("/"), { path: "/", page: 1 });
  assert.deepEqual(ok("/entries"), { path: "/entries", page: 1 });
  assert.deepEqual(ok("/entries?page=3"), { path: "/entries", page: 3 });
  assert.deepEqual(ok("/discussions?page=10000"), { path: "/discussions", page: 10000 });
  for (const bad of ["/?page=2", "/entries?page=0", "/entries?page=-1", "/entries?page=1.5", "/entries?page=10001", "/entries?page=abc", "/entries?page=", "/entries?page=2&q=x", "/entries?type=comparison", "/entries?id=abc", "/discussions?id=abc", "/discussions?topic=rag", "/topics", "/about"]) {
    assert.equal(ok(bad), undefined, bad);
  }
});

test("/entries：title、description、canonical、一个 h1、条目链接和摘要；联系方式被去掉", async () => {
  const { res, html, calls } = await visit("/entries");
  assert.equal(res.status, 200);
  assert.match(html, /<title>答案 · 夹夹<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/jiajia\.example\/entries" \/>/);
  assert.match(html, /<meta name="description" content="夹夹从群里的真实讨论中整理出来的答案/);
  assert.equal(h1s(html), 1);
  assert.match(html, /<ol><li><a href="\/a\/0f1e2d3c-[^"]+">答案标题 1 &lt;b&gt;x&lt;\/b&gt;<\/a><p>结论 1 &amp;/);
  assert.equal(hrefs(html).filter((h) => h.startsWith("/a/")).length, 2);
  assert.doesNotMatch(html, /person@example|13800138000|80861001/);
  assert.doesNotMatch(html, /<b>x<\/b>/);
  assert.equal(calls.filter((c) => c.startsWith("/api/public/entries")).length, 1, "只读一次接口");
  assert.deepEqual(calls, ["/api/public/entries?page=1&pageSize=24"]);
});

test("/entries?page=2：canonical 指向自身，有上一页和下一页的真链接", async () => {
  const { html, calls } = await visit("/entries?page=2", { total: 60 });
  assert.deepEqual(calls, ["/api/public/entries?page=2&pageSize=24"]);
  assert.match(html, /<link rel="canonical" href="https:\/\/jiajia\.example\/entries\?page=2" \/>/);
  assert.match(html, /<title>答案（第 2 页） · 夹夹<\/title>/);
  assert.match(html, /<a rel="prev" href="\/entries">上一页<\/a>/, "第 1 页的地址不带 page");
  assert.match(html, /<a rel="next" href="\/entries\?page=3">下一页<\/a>/);
  assert.equal(h1s(html), 1);
});

test("/entries 第 1 页没有上一页，最后一页没有下一页；只有一页时没有分页", async () => {
  const first = (await visit("/entries", { total: 60 })).html;
  assert.doesNotMatch(first, /rel="prev"/);
  assert.match(first, /<a rel="next" href="\/entries\?page=2">/);
  const last = (await visit("/entries?page=3", { total: 60 })).html;
  assert.match(last, /<a rel="prev" href="\/entries\?page=2">/);
  assert.doesNotMatch(last, /rel="next"/);
  assert.doesNotMatch((await visit("/entries")).html, /<nav/);
});

test("/discussions：问答链接指向 /qa/ 规范地址，无上下文的和不规范的不出现", async () => {
  const { res, html, calls } = await visit("/discussions", {
    conversations: [qa(1), qa(2, { lowInfo: true, question: { text: "看看这个" } }), qa(3, { path: "/qa/oops" }), { kind: "standalone", id: "s", t: "x", message: { text: "闲聊" } }, qa(4, { question: { text: "13800138000 person@example.com" } })],
    convTotal: 5,
  });
  assert.equal(res.status, 200);
  assert.match(html, /<title>原始讨论 · 夹夹<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/jiajia\.example\/discussions" \/>/);
  assert.equal(h1s(html), 1);
  assert.deepEqual(hrefs(html).filter((h) => h.startsWith("/qa/")), [qa(1).path]);
  assert.doesNotMatch(html, /看看这个|闲聊|oops|person@example|13800138000/);
  assert.deepEqual(calls, ["/api/public/conversations?page=1&pageSize=20&view=qa"]);
});

test("/discussions?page=2 的分页和 canonical", async () => {
  const { html } = await visit("/discussions?page=2", { convTotal: 45 });
  assert.match(html, /<link rel="canonical" href="https:\/\/jiajia\.example\/discussions\?page=2" \/>/);
  assert.match(html, /<a rel="prev" href="\/discussions">/);
  assert.match(html, /<a rel="next" href="\/discussions\?page=3">/);
});

test("首页：h1、最近更新的答案、话题入口（空的和地址不对的话题不列）", async () => {
  const { res, html, calls } = await visit("/");
  assert.equal(res.status, 200);
  assert.match(html, /<title>夹夹 · Agent 工程踩坑问答<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/jiajia\.example\/" \/>/);
  assert.equal(h1s(html), 1);
  assert.match(html, /<h2>最近更新<\/h2>/);
  assert.equal(hrefs(html).filter((h) => h.startsWith("/a/")).length, 2);
  assert.match(html, /<a href="\/topics\/rag">检索<\/a>（3 条答案）/);
  assert.doesNotMatch(html, /topics\/empty|Bad Slug|空文件夹|坏地址/);
  for (const link of ["/entries", "/discussions", "/topics"]) assert.ok(hrefs(html).includes(link), link);
  assert.deepEqual([...calls].sort(), ["/api/public/entries?page=1&pageSize=12", "/api/public/topics"]);
});

test("首页：话题读不到只少一块；答案读不到回退外壳", async () => {
  const noTopics = await visit("/", { fail: { "/api/public/topics": 500 } });
  assert.match(noTopics.html, /<h2>最近更新<\/h2>/);
  assert.doesNotMatch(noTopics.html, /按专题看/);
  const noEntries = await visit("/", { fail: { "/api/public/entries": 503 } });
  assert.equal(noEntries.res.status, 200);
  // #795: the fallback is still the shell body; the home page only gains its site JSON-LD in <head>.
  assert.equal(noEntries.html.replace(/<script type="application\/ld\+json">.*?<\/script>/, ""), SHELL);
  assert.match(noEntries.html, /"@id":"https:\/\/jiajia\.example\/#website"/);
});

test("空列表：写一句说明，h1 不空", async () => {
  for (const [path, opts, say] of [["/entries", { entries: [], total: 0 }, "还没有公开的答案。"], ["/discussions", { conversations: [], convTotal: 0 }, "还没有公开的原始讨论。"]]) {
    const { res, html } = await visit(path, opts);
    assert.equal(res.status, 200);
    assert.equal(h1s(html), 1);
    assert.match(html, /<h1[^>]*>[^<]+<\/h1>/);
    assert.ok(html.includes(say), path);
    assert.doesNotMatch(html, /<ol>/);
  }
  const home = await visit("/", { entries: [], total: 0, topicItems: [] });
  assert.match(home.html, /<h1[^>]*>[^<]+<\/h1>/);
  assert.ok(home.html.includes("还没有公开的答案。"));
});

test("读不到就回退原来的外壳：超时、5xx、坏 JSON、越界页码，状态码都是 200", async () => {
  for (const [path, opts] of [
    ["/entries", { fail: { "/api/public/entries": "throw" } }],
    ["/entries", { fail: { "/api/public/entries": 500 } }],
    ["/discussions", { fail: { "/api/public/conversations": 429 } }],
    ["/entries?page=9", { total: 10 }],
    ["/discussions?page=2", { conversations: [], convTotal: 0 }],
  ]) {
    const { res, html } = await visit(path, opts);
    assert.equal(res.status, 200, path);
    assert.equal(html, SHELL, path);
  }
  const slow = Date.now();
  const timed = await visit("/entries", { delay: { "/api/public/entries": 3_000 } });
  assert.equal(timed.html, SHELL);
  assert.ok(Date.now() - slow < 2_500, "超时在 1.2 秒左右，不等 3 秒");
});

test("坏数据：缺 items、total 不是数字时回退外壳；坏条目被跳过", async () => {
  const previous = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ total: 1 }), { status: 200 });
    assert.equal(await (await worker.fetch(req("/entries"), env())).text(), SHELL);
    globalThis.fetch = async () => new Response(JSON.stringify({ items: [], total: "many" }), { status: 200 });
    assert.equal(await (await worker.fetch(req("/entries"), env())).text(), SHELL);
  } finally { globalThis.fetch = previous; }
  const { html } = await visit("/entries", { entries: [entry(1), { id: "x", title: "没有地址" }, entry(3, { path: "/a/../../etc" }), entry(4, { title: "  " }), null], total: 5 });
  // 没有 path 的条目退回 /a/<id>（和前端一样）；path 不规范的跳过。
  assert.deepEqual(hrefs(html).filter((h) => h.startsWith("/a/")).map((h) => h.slice(0, 6)), ["/a/0f1", "/a/x"]);
  assert.ok(hrefs(html).includes("/a/x"));
  assert.doesNotMatch(html, /etc/);
});

test("四种 User-Agent 取到的 HTML 逐字节相同", async () => {
  for (const path of ["/", "/entries", "/entries?page=2", "/discussions"]) {
    const bodies = [];
    for (const ua of ["Mozilla/5.0 (Windows NT 10.0) Chrome/130", "GPTBot/1.1", "ClaudeBot/1.0", "Googlebot/2.1"]) {
      bodies.push((await visit(path, { init: { headers: { "user-agent": ua } }, total: 60, convTotal: 60 })).html);
    }
    assert.ok(bodies[0].includes("<h1"), path);
    assert.equal(new Set(bodies).size, 1, path);
  }
});

test("可见文字里没有邮箱、手机号和 5 位以上的数字", async () => {
  for (const path of ["/", "/entries", "/discussions"]) {
    const { html } = await visit(path, {
      entries: [entry(1, { title: "标题 80861001 与 person@example.com", conclusion: "手机 13800138000，QQ 80861001，邮箱 a.b@c.example" })],
      conversations: [qa(1, { question: { text: "加我 QQ 80861001 看看缓存怎么失效" }, answer: { text: "发到 person@example.com 或 13800138000" } })],
      total: 1, convTotal: 1,
    });
    assert.doesNotMatch(visible(html), /@|\d{5,}/, path);
  }
});

test("staging 照旧 noindex；有查询条件的地址、HEAD、非 GET 不走列表页", async () => {
  const staged = await visit("/entries", { envOver: { ROBOTS_NOINDEX: "1" } });
  assert.match(staged.html, /<meta name="robots" content="noindex, nofollow" \/>/);
  assert.equal(staged.res.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(h1s(staged.html), 1);
  assert.doesNotMatch((await visit("/entries")).html, /name="robots"/);
  const filtered = await visit("/entries?type=comparison");
  assert.equal(filtered.html, SHELL);
  assert.deepEqual(filtered.calls, []);
  const legacy = await visit("/discussions?id=abc");
  assert.equal(legacy.html, SHELL);
  const head = await visit("/entries", { init: { method: "HEAD" } });
  assert.deepEqual(head.calls, []);
  const post = await visit("/entries", { init: { method: "POST" } });
  assert.equal(post.res.status, 405);
});

test("外壳里原来的 JS 入口不变：只替换 #root 里的内容和 head 里的 meta", async () => {
  const { html } = await visit("/entries");
  assert.match(html, /<div id="root"><main id="list-ssr"/);
  assert.equal([...html.matchAll(/<script/g)].length, 0, "不增加脚本");
  assert.equal([...html.matchAll(/<title>/g)].length, 1);
  assert.equal([...html.matchAll(/name="description"/g)].length, 1);
  assert.equal([...html.matchAll(/rel="canonical"/g)].length, 1);
});
