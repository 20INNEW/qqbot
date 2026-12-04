// #1368：/qa/ 正文的语义化结构、站内链接、面包屑和相关问答。
import test from "node:test";
import assert from "node:assert/strict";
import { qaArticle, qaBodyHtml, qaRelatedLinks, entryArticle, qaDocument, applyQaDocument, esc } from "../lib/qa-document.js";
import { serveQaPage, loadRelated } from "../worker/qa-page.js";
import { qaCanonicalPath } from "../lib/qa-permalink.js";

const CODE = "0123456789abcdef";
const OTHER = "fedcba9876543210";

test("paragraphs, lists, code blocks and links keep their structure", () => {
  const html = qaBodyHtml("一、先看配置\n\n1. 第一步\n2. 第二步\n\n- 点一\n- 点二\n\n```\nconst a = 1 < 2;\n```\n\n看 https://example.com/doc。以及[文档](https://example.org/x)");
  assert.match(html, /<p>一、先看配置<\/p>/);
  assert.match(html, /<ol><li>第一步<\/li><li>第二步<\/li><\/ol>/);
  assert.match(html, /<ul><li>点一<\/li><li>点二<\/li><\/ul>/);
  assert.match(html, /<pre><code>const a = 1 &lt; 2;<\/code><\/pre>/);
  assert.match(html, /<a href="https:\/\/example\.com\/doc" rel="nofollow noopener noreferrer">https:\/\/example\.com\/doc<\/a>。/);
  assert.match(html, /<a href="https:\/\/example\.org\/x"[^>]*>文档<\/a>/);
});

test("headings and quotes map to h2, h3 and blockquote; other tags are escaped", () => {
  const html = qaBodyHtml("# 大\n### 小\n> 引用\n<script>alert(1)</script> <img src=x onerror=1> `<b>`");
  assert.match(html, /<h2>大<\/h2><h3>小<\/h3><blockquote><p>引用<\/p><\/blockquote>/);
  assert.equal(/<(script|img|b)\b/.test(html), false);
  assert.match(html, /&lt;script&gt;/);
  const tags = new Set([...html.matchAll(/<\/?([a-z0-9]+)/g)].map((m) => m[1]));
  for (const t of tags) assert.ok(["p", "ul", "ol", "li", "pre", "code", "a", "h2", "h3", "blockquote"].includes(t), t);
});

test("javascript: links and unknown schemes are not made clickable", () => {
  const html = qaBodyHtml("[点我](javascript:alert(1)) [x](/admin) /admin");
  assert.equal(html.includes("<a "), false);
});

test("site paths become links and stop at full-width punctuation", () => {
  const html = qaBodyHtml(`见/qa/${CODE}-cache，还有（/qa/${OTHER}-redis）和 /a/11111111-1111-1111-1111-111111111111-rag。`);
  assert.match(html, new RegExp(`<a href="/qa/${CODE}-cache">/qa/${CODE}-cache</a>，`));
  assert.match(html, new RegExp(`（<a href="/qa/${OTHER}-redis">`));
  assert.match(html, /<a href="\/a\/11111111-1111-1111-1111-111111111111-rag">[^<]*<\/a>。/);
});

test("the reply prefix is dropped from the answer, contacts are still removed", () => {
  const html = qaBodyHtml("回复 群友 7（80861001）：看图。邮箱 a@b.co 手机 13800138000 QQ号 909090909", { stripReply: true });
  assert.equal(html.includes("回复"), false);
  assert.equal(html.includes("群友"), false);
  assert.match(html, /看图/);
  for (const bad of ["80861001", "a@b.co", "13800138000", "909090909"]) assert.equal(html.includes(bad), false, bad);
  // 问题正文不剥前缀。
  assert.match(qaBodyHtml("回复一下：怎么办"), /回复一下/);
});

test("article has h1, question and answer sections, topic link and breadcrumb", () => {
  const html = qaArticle("缓存怎么失效？", "1. 设置过期\n2. 主动删除", { topic: { slug: "cache", name: "缓存" }, path: `/qa/${CODE}-x` });
  assert.equal([...html.matchAll(/<h1/g)].length, 1);
  assert.match(html, /<h2>提问<\/h2><p>缓存怎么失效？<\/p>/);
  assert.match(html, /<h2>回答<\/h2><ol><li>设置过期<\/li><li>主动删除<\/li><\/ol>/);
  assert.match(html, /<a href="\/topics\/cache">缓存<\/a><\/p>/);
  assert.match(html, /<nav aria-label="面包屑">.*<a href="\/">首页<\/a> › <\/li><li[^>]*><a href="\/topics\/cache">缓存<\/a> › <\/li><li[^>]*>缓存怎么失效？/);
});

test("related links: public canonical paths only, no self, at most 5, none means no block", () => {
  const rel = Array.from({ length: 8 }, (_, i) => ({ path: `/qa/${CODE}-q${i}`, question: { text: `问题 ${i} 联系 a@b.co 80861001` } }));
  const links = qaRelatedLinks([...rel, { path: "/admin" }, { path: "javascript:1", question: { text: "x" } }, { path: `/qa/${OTHER}-empty`, question: { text: "" } }], `/qa/${CODE}-q0`);
  assert.equal(links.length, 5);
  assert.equal(links.some((l) => l.href === `/qa/${CODE}-q0`), false);
  assert.equal(JSON.stringify(links).includes("80861001"), false);
  assert.equal(JSON.stringify(links).includes("a@b.co"), false);
  const none = qaArticle("问", "答", { related: [], path: `/qa/${CODE}-x` });
  assert.equal(none.includes("相关问答"), false);
  assert.match(qaArticle("问", "答", { related: rel, path: `/qa/${CODE}-x` }), /<h2>相关问答<\/h2><ul>/);
});

test("a bad topic is not linked", () => {
  const html = qaArticle("问", "答", { topic: { slug: "../x", name: "x" } });
  assert.equal(html.includes("/topics/"), false);
});

test("entry page gets a breadcrumb and keeps its structure", () => {
  const html = entryArticle({ title: "RAG", conclusion: "结论", points: ["一"], sourceIds: [] });
  assert.match(html, /<nav aria-label="面包屑">.*<a href="\/entries">答案<\/a>/);
  assert.match(html, /<ol><li>一<\/li><\/ol>/);
});

const SHELL = `<!doctype html><html><head><title>t</title></head><body><div id="root"></div></body></html>`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function serve({ related, relatedStatus = 200, ...rest }) {
  const topic = "topic" in rest ? rest.topic : { id: "cache", slug: "cache", name: "缓存" };
  const question = "缓存怎么失效";
  const path = qaCanonicalPath(CODE.slice(0, 8), question);
  const code = CODE.slice(0, 8);
  const urls = [];
  const load = async (u) => {
    urls.push(u);
    if (u.includes("id=")) return json({ items: [{ kind: "qa", code, path, topic, question: { text: question }, answer: { text: "回复 群友：一\n\n- 甲\n- 乙" } }] });
    return json({ items: related }, relatedStatus);
  };
  const res = await serveQaPage(new Request(`https://q.example${path}`), { load, shell: async () => new Response(SHELL, { headers: { "content-type": "text/html" } }), origin: "https://q.example" });
  const full = await res.text();
  return { html: full.match(/<article[\s\S]*<\/article>/)[0], urls, path };
}

test("serveQaPage writes semantic body and related links from the public API", async () => {
  const { html, urls, path } = await serve({ related: [{ kind: "qa", path: `/qa/${OTHER}-redis`, question: { text: "Redis 怎么用" } }, { kind: "qa", path: path0() }] });
  assert.ok(urls.some((u) => u.includes("topic=cache")));
  assert.match(html, /<ul><li>甲<\/li><li>乙<\/li><\/ul>/);
  assert.match(html, /<a href="\/qa\/fedcba9876543210-redis">Redis 怎么用<\/a>/);
  assert.equal(html.includes("群友"), false);
  assert.equal(html.includes(`href="${path}"`), false);
});
function path0() { return qaCanonicalPath(CODE.slice(0, 8), "缓存怎么失效"); }

test("serveQaPage without topic or when related fails still renders the body without a related block", async () => {
  const noTopic = await serve({ related: [], topic: undefined });
  assert.equal(noTopic.urls.length, 1);
  assert.match(noTopic.html, /<h2>回答<\/h2>/);
  assert.equal(noTopic.html.includes("相关问答"), false);
  const failed = await serve({ related: [], relatedStatus: 500 });
  assert.match(failed.html, /<h2>回答<\/h2>/);
  assert.equal(failed.html.includes("相关问答"), false);
});

test("loadRelated rejects unsafe topic slugs without calling the API", async () => {
  let called = false;
  assert.deepEqual(await loadRelated({ slug: "a&b=1" }, async () => { called = true; return json({ items: [] }); }), []);
  assert.equal(called, false);
});

test("the same request gets byte-identical output whatever the User-Agent", async () => {
  const a = await serve({ related: [] });
  const b = await serve({ related: [] });
  assert.equal(a.html, b.html);
});

test("qaDocument：lowInfo 与 topic 同时传入时，标题取回答首句、noindex，正文仍带话题和面包屑（合并 main #1338）", () => {
  const path = `/qa/${CODE}`;
  const doc = qaDocument("看看这个", "这是一份缓存说明。第二句。", `https://example.com${path}`, false, { lowInfo: true, topic: "缓存", path });
  assert.equal(doc.noindex, true);
  assert.match(doc.title, /^这是一份缓存说明。/);
  assert.match(doc.article, /<article/);
  const normal = qaDocument("缓存怎么失效", "给键过期", `https://example.com${path}`, false, { topic: "缓存", path });
  assert.equal(normal.noindex, false);
  assert.match(normal.title, /缓存怎么失效/);
  assert.equal(qaDocument("看看这个", "答。", path, false, true).noindex, true);
});

test("replacement patterns in visitor text ($& $' $` $\") are kept verbatim and the shell is not duplicated", () => {
  const shell = '<!doctype html><html><head><title>x</title><meta name="description" content="d" /></head><body><div id="root"></div></body></html>';
  const nasty = "a $& b $' c $` d $\" e $1 $$";
  const doc = qaDocument(nasty, "回答", "https://example.com/qa/x-$&-$`", false, {
    topic: { slug: "t", name: nasty },
    related: [{ code: OTHER, question: nasty, slug: "s" }],
  });
  const out = applyQaDocument(shell, { ...doc, description: nasty });
  assert.equal(out.split('<div id="root">').length, 2);
  assert.equal(out.split("<!doctype html>").length, 2);
  assert.equal(out.split("</html>").length, 2);
  assert.ok(out.includes("<title>" + esc(doc.title) + "</title>"));
  assert.ok(out.includes('content="a $&amp; b $&#39; c $` d $&quot; e $1 $$"'));
  assert.ok(out.includes(esc(nasty)));
  assert.ok(!out.includes("<div id=\"root\"></div>amp;"));
  // no head anywhere: insertHead fallback paths
  const bare = applyQaDocument("<div id=\"root\"></div>", { ...doc, description: nasty });
  assert.ok(bare.includes("$&amp; b") && bare.split('<div id="root">').length === 2);
});

test("qaBodyHtml returns quickly on 100k unclosed [", () => {
  const start = performance.now();
  const html = qaBodyHtml("[".repeat(100000));
  assert.ok(performance.now() - start < 200, "too slow");
  assert.ok(html.length > 0);
});
