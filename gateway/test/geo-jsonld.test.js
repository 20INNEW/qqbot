// 问答/答案页 JSON-LD、出处一行、首页 WebSite + Organization（#795）。
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { serveQaPage } from "../worker/qa-page.js";
import { entryJsonLd, provenanceLine, publicDate, qaJsonLd, siteJsonLd } from "../lib/geo-jsonld.js";
import { qaCanonicalPath } from "../lib/qa-permalink.js";
import { entryCanonicalPath } from "../lib/entry-permalink.js";

const HOST = "qq.example";
const SITE = "https://jiajia.example";
const ID = "0123456789abcdef01234567";
const CODE = "a1b2c3d4";
const QUESTION = "缓存怎么失效？邮箱 person@example.com，QQ号 80861001 </script><script>x</script>";
const ANSWER = "给键设置过期时间。另写 a@b.co 和 909090909 都不该出现。";
const QA_PATH = qaCanonicalPath(CODE, QUESTION);
const ENTRY_ID = "0f1e2d3c-4b5a-4968-8776-655443322110";
const ENTRY_TITLE = "RAG 切块怎么选？邮箱 person@example.com";
const ENTRY_PATH = entryCanonicalPath(ENTRY_ID, ENTRY_TITLE);
const SHELL = `<!doctype html><html><head>
<meta name="description" content="站点说明 &amp; 示例" />
<meta property="og:type" content="website" />
<title>generic</title>
</head><body><div id="root"></div></body></html>`;

const assets = { fetch: async (r) => new URL(r.url).pathname === "/index.html" ? new Response(SHELL, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("missing", { status: 404 }) };
const env = (over = {}) => ({ ALLOWED_HOSTS: HOST, PUBLIC_SITE_URL: `${SITE}/`, ASSETS: assets, ...over });
const req = (path, init = {}) => new Request(`https://${HOST}${path}`, init);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const qaItem = () => ({ kind: "qa", id: ID, code: CODE, path: QA_PATH, t: "2026-10-16T14:30:00.000Z", question: { speaker: "群友7", t: "2026-10-16T14:00:00.000Z", text: QUESTION }, answer: { speaker: "bot", t: "2026-10-16T14:30:00.000Z", text: ANSWER } });
const entry = () => ({
  id: ENTRY_ID, path: ENTRY_PATH, title: ENTRY_TITLE, conclusion: "先按段落切。", points: ["块 512 token"], sourceIds: [ID, "bad"], relatedIds: [],
  contributors: [{ name: "群友小A" }], createdAt: "2026-10-15T08:00:00.000Z", updatedAt: "2026-10-16T08:00:00.000Z",
});

function origin(over = {}) {
  const calls = [];
  const handler = async (request) => {
    const u = new URL(request.url);
    calls.push(u.pathname + u.search);
    if (u.pathname === "/api/public/conversations" && u.searchParams.get("id")) return json({ items: [qaItem()] });
    if (u.pathname === "/api/public/conversations") return json({ total: 1, items: [qaItem()] });
    if (u.pathname === "/api/public/entries" && u.searchParams.get("id")) return json({ items: [entry()] });
    if (u.pathname === "/api/public/entries") return json({ total: 1, items: [entry()] });
    if (u.pathname === "/api/public/topics") return json({ items: [{ slug: "rag", steps: [{ slug: "chunking" }] }] });
    if (u.pathname === "/api/public/meta") return json({ limitations: "精选内容、最小脱敏。\n日期按墨尔本时间。" });
    return new Response("no", { status: 500 });
  };
  return { calls, fetch: over.fetch ?? handler };
}
const callWorker = (request, e = env(), stub = origin()) => worker.fetch(request, e, undefined, { dispatch: stub.fetch });

/** The Worker-answered Q&A page (serveQaPage), with the public read stubbed. */
async function workerQaHtml(over = {}) {
  const load = async () => json({ items: [{ ...qaItem(), ...over }] });
  const shell = async () => new Response(SHELL, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  const res = await serveQaPage(req(QA_PATH), { load, shell, origin: SITE, noindex: false });
  assert.equal(res.status, 200);
  return res.text();
}

const LD = /<script type="application\/ld\+json">(.*?)<\/script>/gs;
const blocks = (html) => [...html.matchAll(LD)].map((m) => JSON.parse(m[1]));
/** JSON-LD 里的所有字符串值（不含键：@context / @type 是协议要求的）。 */
function values(node, out = []) {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) node.forEach((v) => values(v, out));
  else if (node && typeof node === "object") Object.values(node).forEach((v) => values(v, out));
  return out;
}
const isUrl = (s) => /^https?:\/\//.test(s);
const textValues = (data) => values(data).filter((s) => !isUrl(s) && !/^\d{4}-\d{2}-\d{2}$/.test(s) && !s.startsWith("https://schema.org") && !/^(QAPage|Question|Answer|Article|Organization|WebSite)$/.test(s));

test("QA page: QAPage JSON-LD parses, has every field, and carries no contact or author", async () => {
  const html = await workerQaHtml();
  const [ld] = blocks(html);
  assert.equal(blocks(html).length, 1);
  assert.equal(ld["@context"], "https://schema.org");
  assert.equal(ld["@type"], "QAPage");
  const q = ld.mainEntity;
  assert.equal(q["@type"], "Question");
  assert.ok(q.name && q.text);
  assert.equal(q.dateCreated, "2026-10-17");
  assert.equal(q.answerCount, 1);
  assert.equal(q.acceptedAnswer["@type"], "Answer");
  assert.equal(q.acceptedAnswer.text, "给键设置过期时间。另写 和 都不该出现。");
  assert.equal(q.acceptedAnswer.url, `${SITE}${QA_PATH}#answer`);
  for (const s of textValues(ld)) {
    assert.equal(s.includes("@"), false, s);
    assert.equal(/\d{5,}/.test(s), false, s);
  }
  const raw = JSON.stringify(ld);
  for (const bad of ["群友7", "person", "80861001", "909090909", "author"]) assert.equal(raw.includes(bad), false, bad);
  // 脚本里的 `</script>` 被转义，页面上只有一个 JSON-LD 脚本，没有被提前结束。
  assert.equal(html.includes("</script><script>x"), false);
  assert.equal([...html.matchAll(/<script/g)].length, 1);
});

test("QA page body: provenance line with date and a link to the discussion; the answer is linkable", async () => {
  const html = await workerQaHtml();
  assert.match(html, /<p id="provenance"[^>]*>来自夹夹 QQ 群讨论，审核后公开 · <time datetime="2026-10-17">2026-10-17<\/time>。<a href="\/discussions\?id=a1b2c3d4">查看原始讨论<\/a><\/p>/);
  assert.match(html, /<section><h2>回答<\/h2><p>给键设置过期时间/);
  // 可见正文与 JSON-LD 一致：回答文字出现在页面上。
  assert.ok(html.includes(blocks(html)[0].mainEntity.acceptedAnswer.text));
});

test("Answer page: Article JSON-LD with headline, dates, publisher 夹夹; provenance links the first source", async () => {
  const html = await (await callWorker(req(ENTRY_PATH))).text();
  const [ld] = blocks(html);
  assert.equal(ld["@type"], "Article");
  assert.equal(ld.headline, "RAG 切块怎么选？邮箱");
  assert.equal(ld.datePublished, "2026-10-15");
  assert.equal(ld.dateModified, "2026-10-16");
  assert.deepEqual(ld.publisher, { "@type": "Organization", name: "夹夹", url: SITE });
  for (const s of textValues(ld)) { assert.equal(s.includes("@"), false, s); assert.equal(/\d{5,}/.test(s), false, s); }
  assert.equal(JSON.stringify(ld).includes("群友小A"), false);
  assert.match(html, new RegExp(`来自夹夹 QQ 群讨论，审核后公开 · <time datetime="2026-10-16">2026-10-16</time>。<a href="/qa/${ID}">查看原始讨论</a>`));
});

test("QA page served through worker.fetch gets the same QAPage JSON-LD", async () => {
  const html = await (await callWorker(req(QA_PATH))).text();
  assert.equal(blocks(html)[0]?.["@type"], "QAPage");
  assert.match(html, /id="provenance"/);
});

test("same URL, four user agents, byte-identical HTML", async () => {
  const agents = ["Mozilla/5.0 (X11; Linux x86_64)", "GPTBot/1.1", "ClaudeBot/1.0", "Googlebot/2.1"];
  for (const path of [QA_PATH, ENTRY_PATH, "/"]) {
    const bodies = [];
    for (const ua of agents) bodies.push(await (await callWorker(req(path, { headers: { "user-agent": ua } }))).text());
    assert.equal(new Set(bodies).size, 1, path);
  }
});

test("home: WebSite + Organization, no SearchAction, body untouched", async () => {
  const html = await (await callWorker(req("/"))).text();
  const [ld] = blocks(html);
  const graph = ld["@graph"];
  assert.deepEqual(graph.map((n) => n["@type"]), ["WebSite", "Organization"]);
  for (const node of graph) { assert.equal(node.name, "夹夹"); assert.equal(node.url, `${SITE}/`); }
  assert.equal(JSON.stringify(ld).includes("SearchAction"), false);
  // The ids are what the list pages' isPartOf points at (#1370).
  assert.deepEqual(graph.map((n) => n["@id"]), [`${SITE}/#website`, `${SITE}/#organization`]);
  // 正文归列表页的切片；这里只确认外壳的根节点还在，且 JSON-LD 在 <head> 里。
  assert.match(html, /<div id="root">/);
  assert.ok(html.indexOf("application/ld+json") < html.indexOf("</head>"));
  // 子页不带首页的结构化数据。
  const about = await (await callWorker(req("/about"))).text();
  assert.equal(blocks(about).length, 0);
});

test("unit: publicDate uses Melbourne time; builders omit missing dates; script text is escaped", () => {
  assert.equal(publicDate("2026-10-16T14:30:00.000Z"), "2026-10-17");
  assert.equal(publicDate("2026-10-16T12:00:00.000Z"), "2026-10-16");
  assert.equal(publicDate("not a date"), undefined);
  assert.equal(publicDate(undefined), undefined);
  assert.equal(provenanceLine(undefined, undefined), `<p id="provenance" style="color:#6b645a;font-size:0.9rem">来自夹夹 QQ 群讨论，审核后公开</p>`);
  const ld = JSON.parse(qaJsonLd({ question: { text: "a</script>b " }, answer: { text: "" }, code: CODE }, `${SITE}/qa/x`).replace(/^<script[^>]*>|<\/script>$/g, ""));
  assert.equal(ld.mainEntity.answerCount, 0);
  assert.equal("acceptedAnswer" in ld.mainEntity, false);
  assert.equal("dateCreated" in ld.mainEntity, false);
  assert.equal(entryJsonLd({ title: "t" }, `${SITE}/a/x`, "").includes("datePublished"), false);
  assert.equal(siteJsonLd("").includes("\"url\":\"/\""), true);
});


// 问题和答案里的 $& $' $` $" 在 String.replace 里是替换模式；注入路径必须按字面写入，外壳不重复。
test("QA document keeps $& $' $` $\" literally in title, description, h1 and JSON-LD without duplicating the shell", async () => {
  const { qaDocument, applyQaDocument } = await import("../lib/qa-document.js");
  const q = "价格是 $& 还是 $' 或者 $` 以及 $\" 呢";
  const a = "答案：$& 表示匹配，$' 表示后文，$` 表示前文，$\" 是引号";
  const shell = '<!doctype html><html><head><title>夹夹</title><meta name="description" content="x" /></head><body><div id="root"></div></body></html>';
  const jsonLd = qaJsonLd({ question: { text: q }, answer: { text: a } }, "https://example.test/qa/x");
  const doc = qaDocument(q, a, "https://example.test/qa/x", false, { geo: { jsonLd } });
  const out = applyQaDocument(shell, doc);
  const decoded = out.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  for (const piece of ["$&", "$'", "$`", '$"']) {
    assert.ok(decoded.includes(piece), `${piece} survives`);
  }
  assert.match(out, /<h1[^>]*>价格是 \$&amp; 还是 \$&#39; 或者 \$` 以及 \$&quot; 呢<\/h1>/);
  assert.match(out, /<title>[^<]*\$&amp;[^<]*<\/title>/);
  assert.match(out, /<meta name="description" content="[^"]*\$&amp;/);
  const ld = out.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1];
  assert.ok(JSON.parse(ld).mainEntity.acceptedAnswer.text.includes("$' 表示后文，$` 表示前文，$\" 是引号"));
  for (const once of ["<!doctype html>", "</head>", "</html>", '<div id="root">', "<body>"]) {
    assert.equal(out.split(once).length - 1, 1, `${once} appears once`);
  }
});
