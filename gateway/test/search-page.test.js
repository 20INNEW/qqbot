// /search?q= 的服务端正文（#1656）。合成数据，不连真实接口。
// 不跑脚本的访问者要在 HTML 里看到第一页结果，或页面上已有的空状态，而不是空的 #root。
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { entryCanonicalPath } from "../lib/entry-permalink.js";
import { qaCanonicalPath } from "../lib/qa-permalink.js";
import { dropSearchRenderHeader, SEARCH_RENDER_HEADER, searchPageRequest, searchZeroEligible } from "../worker/page-search.js";

const HOST = "qq.example";
const SHELL = `<!doctype html><html><head>
<meta name="description" content="generic" />
<title>夹夹 · Agent 工程踩坑问答</title>
</head><body><div id="root"></div><script>var decoy = "/a/not-a-result /qa/not-a-result";</script></body></html>`;
const assets = { fetch: async (r) => new URL(r.url).pathname === "/index.html" ? new Response(SHELL, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("missing", { status: 404 }) };
const env = (over = {}) => ({ ALLOWED_HOSTS: HOST, PUBLIC_SITE_URL: "https://jiajia.example/", ASSETS: assets, ...over });
const req = (path, init = {}) => new Request(`https://${HOST}${path}`, init);

const id = (n) => `0f1e2d3c-4b5a-4968-8776-6554433221${String(n).padStart(2, "0")}`;
const entry = (n, over = {}) => ({ id: id(n), path: entryCanonicalPath(id(n), `答案标题 ${n} <b>x</b>`), title: `答案标题 ${n} <b>x</b>`, conclusion: `结论 ${n} & 联系 person@example.com 13800138000 QQ号 80861001。`, ...over });
const qa = (n, over = {}) => {
  const code = `a${String(n).padStart(7, "0")}`;
  const question = `问题 ${n}：RAG 怎么切块？`;
  return { kind: "qa", id: `m${n}`, code, path: qaCanonicalPath(code, question), question: { text: question }, answer: { text: `回答 ${n}` }, ...over };
};
const interview = (n, over = {}) => ({ id: `iv${n}`, title: `面经标题 ${n}`, company: "示例公司", role: "后端", round: "一面", questions: [`讲讲 RAG ${n}`], ...over });

const EMPTY = { items: [], total: 0 };
const searchBody = (over = {}) => ({
  entries: { items: [entry(1), entry(2)], total: 2 },
  qa: { items: [qa(1), qa(2, { lowInfo: true, question: { text: "看看这个" }, listSubtitle: "2026-09-20 · 先看仓库目录" }), qa(3, { path: "/qa/oops" })], total: 3 },
  interviews: { items: [interview(1)], total: 1 },
  ...over,
});

/** 公开搜索的替身。 */
async function visit(path, { init = {}, body = searchBody(), status = 200, delay = 0, envOver = {} } = {}) {
  const calls = [];
  const dispatch = async (request) => {
    const u = new URL(request.url);
    const headers = request.headers;
    calls.push({ path: u.pathname + u.search, cookie: headers.get("cookie"), render: headers.get("x-qqbot-search-render") });
    if (delay) await new Promise((r) => setTimeout(r, delay));
    if (u.pathname === "/api/public/search") {
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }
    return new Response("no", { status: 500 });
  };
  const res = await worker.fetch(req(path, init), env(envOver), undefined, { dispatch });
  const html = await res.text();
  return { res, html, calls, root: rootOf(html), plain: html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "") };
}

const rootOf = (html) => {
  const start = html.indexOf('<div id="root">');
  const end = html.indexOf("</div>", start);
  return start === -1 ? "" : html.slice(start, end === -1 ? undefined : end);
};
const h1s = (html) => [...html.matchAll(/<h1\b/g)].length;
const hrefs = (html) => [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]);

test("/search?q=RAG：无脚本的 HTML 里有答案和原始讨论的标题与链接", async () => {
  const { res, html, root, plain, calls } = await visit("/search?q=RAG", { init: { headers: { cookie: "session=secret", "user-agent": "GPTBot" } } });
  assert.equal(res.status, 200);
  assert.match(html, /<title>搜索「RAG」 · 夹夹<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/jiajia\.example\/search\?q=RAG" \/>/);
  assert.equal(h1s(html), 1);
  assert.match(root, /id="search-ssr"/);
  assert.match(root, /答案标题 1 &lt;b&gt;x&lt;\/b&gt;/);
  assert.match(root, /问题 1：RAG 怎么切块？/);
  assert.match(root, /看看这个/, "搜索页不过滤 lowInfo，接口返回的就列出来");
  assert.match(root, /看看这个（2026-09-20 · 先看仓库目录）/, "短标题在链接文字里带上日期和回答开头");
  assert.doesNotMatch(root, /oops/);
  assert.match(root, /面经标题 1/);
  assert.ok(hrefs(root).some((h) => h.startsWith("/a/")), "答案链接");
  assert.ok(hrefs(root).some((h) => h.startsWith("/qa/")), "原始讨论链接");
  assert.ok(hrefs(root).includes("/interviews?id=iv1"), "面经链接");
  assert.doesNotMatch(plain, /person@example|13800138000|80861001|<b>x<\/b>|not-a-result/);
  assert.match(plain, /\/a\/0f1e2d3c-/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/api/public/search?q=RAG&page=1&pageSize=20");
  assert.equal(calls[0].cookie, null, "服务端读取不带访客 cookie");
  assert.equal(calls[0].render, "1", "服务端页面读取带上内部标记，不计入 search_zero");
  const other = await visit("/search?q=RAG", { init: { headers: { "user-agent": "Mozilla/5.0" } } });
  assert.equal(other.html, html, "不看 User-Agent");
});

test("/search?q= 带 ask 仍是第一页结果；多出来的原始讨论和面经有查看全部", async () => {
  const { root, calls } = await visit("/search?q=RAG&ask=1", {
    body: searchBody({
      qa: { items: [qa(1)], total: 8 },
      interviews: { items: [interview(1), interview(2), interview(3), interview(4), interview(5), interview(6)], total: 6 },
    }),
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/api/public/search?q=RAG&page=1&pageSize=20");
  assert.match(root, /id="search-ssr"/);
  assert.equal(hrefs(root).filter((h) => h.startsWith("/interviews?id=")).length, 5, "面经只列前 5 条");
  assert.ok(hrefs(root).includes("/discussions?q=RAG"));
  assert.ok(hrefs(root).includes("/interviews?q=RAG"));
});

test("零结果：空状态写在正文里，不是空白壳", async () => {
  const { res, root, plain } = await visit(`/search?q=${encodeURIComponent("无此词")}`, {
    body: { entries: EMPTY, qa: EMPTY, interviews: EMPTY, knowledge: { items: [{ topic: "精华不算" }], total: 1 } },
  });
  assert.equal(res.status, 200);
  assert.match(root, /没找到「无此词」/);
  assert.match(root, /答案、原始讨论和面经里都没有。/);
  assert.match(root, /换个说法试试。/);
  assert.equal(h1s(plain), 1);
  assert.deepEqual(hrefs(root).filter((h) => h.startsWith("/a/") || h.startsWith("/qa/") || h.startsWith("/interviews?id=")), []);
  assert.doesNotMatch(root, /精华不算/);
});

test("有一组失败、其余有结果：列出读到的，不说没找到", async () => {
  const { root } = await visit("/search?q=RAG", {
    body: { entries: { error: "内容暂不可用" }, qa: { items: [qa(1)], total: 1 }, interviews: EMPTY },
  });
  assert.match(root, /问题 1：RAG 怎么切块？/);
  assert.doesNotMatch(root, /没找到|换个说法试试/);
});

test("一组失败且其余为零，或整次读不到：仍是原来的外壳", async () => {
  for (const spec of [
    { body: { entries: { error: "内容暂不可用" }, qa: EMPTY, interviews: EMPTY } },
    { status: 500, body: "x" },
    { status: 429, body: { error: "请求过于频繁，请稍后重试" } },
    { delay: 1_500, body: searchBody() },
  ]) {
    const { res, root, html } = await visit("/search?q=RAG", spec);
    assert.equal(res.status, 200);
    assert.match(root, /<div id="root">\s*$/, JSON.stringify(spec));
    assert.doesNotMatch(html, /search-ssr|没找到/);
  }
});

test("没有合法 q 的地址不读搜索接口，外壳保持空白", async () => {
  const long = "词".repeat(121);
  for (const path of ["/search", "/search?q=", "/search?q=%20", "/search?q=a&q=b", `/search?q=${encodeURIComponent(long)}`, "/search?ask=1"]) {
    const { res, html, calls } = await visit(path);
    assert.equal(res.status, 200, path);
    assert.match(html, /<div id="root"><\/div>/, path);
    assert.doesNotMatch(html, /search-ssr/, path);
    assert.equal(calls.length, 0, path);
  }
});

test("searchPageRequest 只接受一个 1–120 字的 q，其它参数留着也不挡", () => {
  const ok = (s) => searchPageRequest(new URL(`https://x.example${s}`));
  assert.deepEqual(ok("/search?q=RAG"), { q: "RAG" });
  assert.deepEqual(ok("/search?q=%20RAG%20"), { q: "RAG" });
  assert.deepEqual(ok("/search?q=RAG&ask=1"), { q: "RAG" });
  for (const bad of ["/search", "/search?q=", "/search?q=%20", "/search?q=a&q=b", `/search?q=${encodeURIComponent("词".repeat(121))}`, "/entries?q=RAG"]) {
    assert.equal(ok(bad), undefined, bad);
  }
});

test("页面自己的读取不记零结果，访客加上同样的头也会被入口剥掉", () => {
  const empty = { items: [], total: 0 };
  const hit = { items: [{}], total: 1 };
  const get = (header) => new Request("https://x.example/api/public/search?q=RAG", { headers: header ? { [SEARCH_RENDER_HEADER]: header } : {} });
  assert.equal(searchZeroEligible(get("1"), "1", empty, empty, empty), false);
  assert.equal(searchZeroEligible(get(), "1", empty, empty, empty), true);
  assert.equal(searchZeroEligible(get(), "2", empty, empty, empty), false);
  assert.equal(searchZeroEligible(get(), "1", hit, empty, empty), false);
  assert.equal(searchZeroEligible(get(), "1", { error: "内容暂不可用" }, empty, empty), false);
  assert.equal(searchZeroEligible(new Request("https://x.example/api/public/search?q=RAG", { method: "POST" }), "1", empty, empty, empty), false);
  const stripped = dropSearchRenderHeader(get("1"));
  assert.equal(stripped.headers.get(SEARCH_RENDER_HEADER), null);
  assert.equal(searchZeroEligible(stripped, "1", empty, empty, empty), true);
  const plain = get();
  assert.equal(dropSearchRenderHeader(plain), plain);
});

test("查询词里的标记和联系方式不会进正文", async () => {
  const q = `<script>alert(1)</script> person@example.com`;
  const { root, plain } = await visit(`/search?q=${encodeURIComponent(q)}`, { body: { entries: EMPTY, qa: EMPTY, interviews: EMPTY } });
  assert.match(root, /没找到「/);
  assert.match(root, /&lt;script&gt;/);
  assert.doesNotMatch(root, /<script|person@example/);
  assert.match(plain, /没找到「/);
});
