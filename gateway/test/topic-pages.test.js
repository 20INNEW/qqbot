// 话题文件夹页的服务端输出（#1366，接手 #535）。
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { entryCanonicalPath } from "../lib/entry-permalink.js";
import { parseTopicPage, legacyTopicLocation } from "../worker/page-topics.js";
import { buildSitemap } from "../worker/sitemap.js";

const HOST = "qq.example";
const SITE = "https://jiajia.example";
const SHELL = `<!doctype html><html><head>
<meta name="description" content="generic" />
<meta property="og:type" content="website" />
<meta property="og:title" content="generic title" />
<meta property="og:description" content="generic desc" />
<title>generic title</title>
</head><body><div id="root"></div></body></html>`;
const assets = { fetch: async (r) => new URL(r.url).pathname === "/index.html" ? new Response(SHELL, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("missing", { status: 404 }) };
const env = (over = {}) => ({ ALLOWED_HOSTS: HOST, PUBLIC_SITE_URL: `${SITE}/`, ASSETS: assets, ...over });
const req = (path, init = {}) => new Request(`https://${HOST}${path}`, init);

const uuid = (n) => `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
const SOURCE = "0123456789abcdef01234567";
function answer(n, over = {}) {
  const title = `答案${n} 切块 <b>怎么选</b> 邮箱 person${n}@example.com QQ 8086100${n}`;
  return { id: uuid(n), path: entryCanonicalPath(uuid(n), title), title, conclusion: `先固定长度 & 再看召回，联系 8086100${n}`, sourceIds: [SOURCE, "bad"], step: 0, ...over };
}
const TOPICS = {
  items: [
    { id: "rag", slug: "rag", name: "RAG <检索>", intro: "检索增强 & 切块", entryCount: 3, steps: [{ index: 0, name: "入门", slug: "basics", count: 2 }, { index: 1, name: "无短名", count: 0 }] },
    { id: "empty", slug: "empty", name: "空文件夹", intro: "", entryCount: 0, steps: [] },
  ],
};
const DETAIL = {
  items: [{
    id: "rag", name: "RAG <检索>", intro: "检索增强 & 切块 QQ 8086100",
    steps: [{ index: 0, name: "入门", slug: "basics", entries: [answer(1), answer(2)] }, { index: 1, name: "无短名", entries: [] }],
    unstepped: [answer(3, { step: null })],
  }],
};
const EMPTY_DETAIL = { items: [{ id: "empty", name: "空文件夹", intro: "", steps: [], unstepped: [] }] };

/** Dispatch stand-in for /api/public/topics. Records every call. */
async function visit(path, { init = {}, envOver = {}, topics = TOPICS, detail = DETAIL, fail = false, hang = false } = {}) {
  const calls = [];
  const dispatch = async (request) => {
    const u = new URL(request.url);
    calls.push(u.pathname + u.search);
    if (fail) throw new Error("down");
    if (hang) return new Promise(() => {});
    if (u.pathname !== "/api/public/topics") return new Response("no", { status: 500 });
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const id = u.searchParams.get("id");
    if (!id) return json(200, topics);
    if (id === "rag") return json(200, detail);
    if (id === "empty") return json(200, EMPTY_DETAIL);
    return json(404, { error: "专题不存在" });
  };
  const res = await worker.fetch(req(path, init), env(envOver), undefined, { dispatch });
  return { res, html: await res.text(), calls };
}

const h1s = (html) => [...html.matchAll(/<h1[ >]/g)].length;
const hrefs = (html) => [...html.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1]);

test("parseTopicPage and legacyTopicLocation", () => {
  assert.deepEqual(parseTopicPage("/topics"), { slug: "", sub: "" });
  assert.deepEqual(parseTopicPage("/topics/rag"), { slug: "rag", sub: "" });
  assert.deepEqual(parseTopicPage("/topics/rag/basics"), { slug: "rag", sub: "basics" });
  for (const bad of ["/topics/", "/topics/Rag", "/topics/a/b/c", "/topic/rag", "/topics/a b"]) assert.equal(parseTopicPage(bad), undefined, bad);
  const loc = (p) => legacyTopicLocation(new URL(`https://x.example${p}`));
  assert.equal(loc("/topics?id=rag"), "/topics/rag");
  assert.equal(loc("/topics?id=rag&filter=picks"), "/topics/rag?filter=picks");
  assert.equal(loc("/topics?id=Bad"), undefined);
  assert.equal(loc("/topics?id=a&id=b"), undefined);
  assert.equal(loc("/topics?filter=picks"), undefined);
  assert.equal(loc("/entries?topic=rag"), undefined, "the library's folder filter stays a filter");
});

test("overview: title, description, canonical, one h1, a link per folder, breadcrumb, escaped", async () => {
  const { res, html, calls } = await visit("/topics");
  assert.equal(res.status, 200);
  assert.match(html, /<title>话题 · 夹夹<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/jiajia\.example\/topics" \/>/);
  assert.match(html, /<meta name="description" content="夹夹整理的 2 个话题文件夹，共 3 条答案：RAG &lt;检索&gt;、空文件夹。" \/>/);
  assert.equal(h1s(html), 1);
  assert.match(html, /<h1[^>]*>话题<\/h1>/);
  assert.ok(hrefs(html).includes("/topics/rag") && hrefs(html).includes("/topics/empty"));
  assert.match(html, /RAG &lt;检索&gt;<\/a>（3 条答案）/);
  assert.match(html, /<nav aria-label="面包屑"><a href="\/">首页<\/a> › 话题<\/nav>/);
  assert.doesNotMatch(html, /<检索>/, "folder names are escaped");
  assert.deepEqual(calls, ["/api/public/topics"]);
  assert.doesNotMatch(html, /noindex/, "production overview is indexable");
});

test("folder page: title, canonical, h1, entry links, sub-folder links, breadcrumb, no contacts", async () => {
  const { res, html, calls } = await visit("/topics/rag");
  assert.equal(res.status, 200);
  assert.match(html, /<title>RAG &lt;检索&gt; · 话题 · 夹夹<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/jiajia\.example\/topics\/rag" \/>/);
  assert.equal(h1s(html), 1);
  const links = hrefs(html);
  assert.ok(links.includes(answer(1).path) && links.includes(answer(2).path) && links.includes(answer(3).path), "entry links");
  assert.ok(links.includes("/topics/rag/basics"), "sub-folder link");
  assert.ok(!links.some((h) => h.includes("无短名")), "a step without a slug has no address");
  assert.ok(links.includes(`/qa/${SOURCE}`) && !links.includes("/qa/bad"), "one source link per answer, only well-formed ids");
  assert.match(html, /<nav aria-label="面包屑"><a href="\/">首页<\/a> › <a href="\/topics">话题<\/a> › RAG &lt;检索&gt;<\/nav>/);
  assert.doesNotMatch(html, /example\.com|person\d|8086100|<b>/, "no mail address, QQ number or raw markup");
  // #1458: the cached folder list is read first (existence, 404, failure window); then the folder itself.
  assert.deepEqual(calls, ["/api/public/topics", "/api/public/topics?id=rag"]);
});

test("sub-folder page lists only that step, with a three-level breadcrumb and its own title", async () => {
  const { res, html } = await visit("/topics/rag/basics");
  assert.equal(res.status, 200);
  assert.match(html, /<title>入门 · RAG &lt;检索&gt; · 话题 · 夹夹<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/jiajia\.example\/topics\/rag\/basics" \/>/);
  assert.equal(h1s(html), 1);
  assert.match(html, /<h1[^>]*>入门<\/h1>/);
  const links = hrefs(html);
  assert.ok(links.includes(answer(1).path) && links.includes(answer(2).path));
  assert.ok(!links.includes(answer(3).path), "the unfiled answer belongs to the folder page");
  assert.match(html, /<a href="\/topics\/rag">RAG &lt;检索&gt;<\/a> › 入门<\/nav>/);
});

test("missing folder or sub-folder is a real 404 that keeps the shell; an unknown slug costs one read", async () => {
  for (const path of ["/topics/nope", "/topics/rag/nope"]) {
    const { res, html } = await visit(path);
    assert.equal(res.status, 404, path);
    assert.match(html, /<div id="root"><\/div>/, "the shell, not a 200 page with content");
    assert.doesNotMatch(html, /canonical/);
  }
  assert.equal((await visit("/topics/rag/%E6%97%A0")).res.status, 404, "an address no folder can have was never a page");
});

test("an unreadable source answers with the original shell and 200: down, timeout-shaped, 5xx", async () => {
  for (const opts of [{ fail: true }, { topics: null }]) {
    const { res, html } = await visit("/topics", opts.fail ? opts : { topics: { oops: 1 } });
    assert.equal(res.status, 200);
    assert.match(html, /<title>generic title<\/title>/);
    assert.match(html, /<div id="root"><\/div>/);
  }
  const { res } = await visit("/topics/rag", { detail: { items: [] } });
  assert.equal(res.status, 200, "an answer that is not the folder asked for is unknown, not 404");
});

test("a read that hangs falls back to the shell within the short timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = visit("/topics", { hang: true });
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(1_300);
  const { res, html } = await pending;
  assert.equal(res.status, 200);
  assert.match(html, /<div id="root"><\/div>/);
});

test("an empty folder renders, says so, is noindex and is not in the sitemap", async () => {
  const { res, html } = await visit("/topics/empty");
  assert.equal(res.status, 200);
  assert.match(html, /这个文件夹还没有答案/);
  assert.match(html, /<meta name="robots" content="noindex, nofollow" \/>/);
  const sitemap = async () => (await buildSitemap("/sitemap.xml", SITE, async (p) => {
    const u = new URL(`https://o.example${p}`);
    if (u.pathname === "/api/public/topics") return Response.json(TOPICS);
    return Response.json({ items: [], total: 0 });
  })).text();
  const xml = await sitemap();
  assert.ok(xml.includes(`${SITE}/topics/rag</loc>`) && xml.includes(`${SITE}/topics/rag/basics</loc>`));
  assert.ok(!xml.includes("/topics/empty"), "empty folder stays out");
  assert.ok(!xml.includes("无短名"));
});

test("legacy /topics?id=x is a 301 to the folder (other parameters kept); /entries?topic= and ?filter=picks are untouched", async () => {
  const a = await visit("/topics?id=rag");
  assert.equal(a.res.status, 301);
  assert.equal(a.res.headers.get("location"), "/topics/rag");
  assert.deepEqual(a.calls, [], "a redirect needs no read");
  const b = await visit("/topics?id=rag&filter=picks");
  assert.equal(b.res.headers.get("location"), "/topics/rag?filter=picks");
  for (const path of ["/topics?filter=picks", "/topics/rag?filter=picks", "/entries?topic=rag"]) {
    const { res, html, calls } = await visit(path);
    assert.equal(res.status, 200, path);
    assert.match(html, /<title>generic title<\/title>/, `${path} keeps the app's shell`);
    assert.deepEqual(calls, [], path);
  }
  const head = await visit("/topics?id=rag", { init: { method: "HEAD" } });
  assert.equal(head.res.status, 301);
  assert.equal(head.html, "");
});

test("staging: noindex in the header and the page; HEAD has no body", async () => {
  const { res, html } = await visit("/topics/rag", { envOver: { ROBOTS_NOINDEX: "1" } });
  assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.match(html, /<meta name="robots" content="noindex, nofollow" \/>/);
  const head = await visit("/topics/rag", { init: { method: "HEAD" } });
  assert.equal(head.res.status, 200);
  assert.doesNotMatch(head.html, /canonical/, "HEAD gets the shell, not a rendered page");
});

test("the same URL gets the same bytes whatever the User-Agent", async () => {
  const agents = ["Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0", "GPTBot/1.1", "ClaudeBot/1.0", "Googlebot/2.1"];
  for (const path of ["/topics", "/topics/rag", "/topics/rag/basics"]) {
    const bodies = [];
    for (const ua of agents) bodies.push((await visit(path, { init: { headers: { "user-agent": ua } } })).html);
    assert.ok(bodies.every((b) => b === bodies[0]), path);
  }
});

test("a withdrawn answer is gone on the next request (no body is cached)", async () => {
  const before = await visit("/topics/rag");
  const after = await visit("/topics/rag", { detail: { items: [{ ...DETAIL.items[0], steps: [{ ...DETAIL.items[0].steps[0], entries: [answer(2)] }, DETAIL.items[0].steps[1]] }] } });
  assert.ok(hrefs(before.html).includes(answer(1).path));
  assert.ok(!hrefs(after.html).includes(answer(1).path));
});

test("only entries with a canonical answer path are linked; a long list is cut and says so", async () => {
  const many = Array.from({ length: 205 }, (_, i) => answer(i + 1));
  const detail = { items: [{ id: "rag", name: "RAG", intro: "", steps: [{ index: 0, name: "入门", slug: "basics", entries: [...many, { ...answer(999), path: "https://evil.example/x" }] }], unstepped: [] }] };
  const { html } = await visit("/topics/rag", { detail });
  assert.ok(!html.includes("evil.example"));
  assert.equal(hrefs(html).filter((h) => h.startsWith("/a/")).length, 200);
  assert.match(html, /只列出前 200 条，共 205 条/);
});
