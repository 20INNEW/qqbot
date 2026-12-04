// 公开页的 Markdown 版本（#1369）：`Accept: text/markdown` 和规范路径后加 `.md`。
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { entryCanonicalPath } from "../lib/entry-permalink.js";
import { qaCanonicalPath } from "../lib/qa-permalink.js";
import { mdText, prefersMarkdown, stripMarkdownSuffix } from "../lib/page-markdown.js";

const HOST = "qq.example";
const SITE = "https://jiajia.example";
const QA_ID = "0123456789abcdef01234567";
const CODE = QA_ID.slice(0, 8);
const QUESTION = "缓存怎么失效？邮箱 person@example.com，QQ号 80861001 # 不是标题";
const ANSWER = "给键设置过期时间。另写 a@b.co、13800138000 和 909090909 都不该出现。[点我](http://evil.example) *强调*";
const QA_PATH = qaCanonicalPath(CODE, QUESTION);
const ENTRY_ID = "0f1e2d3c-4b5a-4968-8776-655443322110";
const SOURCE = "0123456789abcdef01234567";
const ENTRY_PATH = entryCanonicalPath(ENTRY_ID, "RAG 切块怎么选");
const SHELL = `<!doctype html><html><head>
<meta name="description" content="generic" />
<meta property="og:type" content="website" />
<meta property="og:title" content="generic title" />
<meta property="og:description" content="generic desc" />
<title>generic title</title>
</head><body><div id="root"></div></body></html>`;

const assets = { fetch: async (r) => new URL(r.url).pathname === "/index.html" ? new Response(SHELL, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("missing", { status: 404 }) };
const env = (over = {}) => ({ ALLOWED_HOSTS: HOST, PUBLIC_SITE_URL: `${SITE}/`, ASSETS: assets, ...over });

const qaItem = (over = {}) => ({ kind: "qa", id: QA_ID, code: CODE, path: QA_PATH, question: { speaker: "群友7", text: QUESTION }, answer: { speaker: "bot", text: ANSWER }, ...over });
const entry = (over = {}) => ({
  id: ENTRY_ID, path: ENTRY_PATH, title: "RAG 切块：<chunk> 怎么选？邮箱 person@example.com", conclusion: "先按段落切，再看召回，QQ号 80861001。",
  points: ["块 512 token & 重叠 64", "- 别切断表格"], discussion: { sides: [{ label: "固定长度", reasons: ["简单"] }, { label: "按语义", reasons: ["召回好"] }], consensus: "先固定长度" },
  sourceIds: [SOURCE, "bad"], contributors: [{ name: "群友小A" }], ...over,
});

/** Dispatch stand-in: conversations and entries; `state` picks found / missing / down. */
async function visit(path, { headers = {}, method = "GET", state = {}, envOver = {} } = {}) {
  const dispatch = async (request) => {
    const u = new URL(request.url);
    const mode = u.pathname === "/api/public/conversations" ? (state.qa ?? "found") : u.pathname === "/api/public/entries" ? (state.entry ?? "found") : "other";
    if (mode === "other") return new Response("no", { status: 500 });
    if (mode === "down") throw new Error("down");
    if (mode === "missing") return new Response(JSON.stringify({ error: "内容暂不可用" }), { status: 404, headers: { "content-type": "application/json" } });
    const items = u.pathname === "/api/public/entries" ? [state.entryItem ?? entry()] : [state.qaItem ?? qaItem()];
    return new Response(JSON.stringify({ items }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const res = await worker.fetch(new Request(`https://${HOST}${path}`, { method, headers }), env(envOver), undefined, { dispatch });
  return { res, body: await res.text() };
}

const MD = { accept: "text/markdown" };
const PAGES = [["问答页", QA_PATH], ["答案页", ENTRY_PATH]];

test("prefersMarkdown: markdown must outrank html; a bare wildcard is still html", () => {
  const yes = ["text/markdown", "text/markdown, */*", "text/markdown, text/html", "text/markdown, text/html;q=0.9", "TEXT/MARKDOWN;q=0.8, text/html;q=0.5", "text/html;q=0.5, text/markdown"];
  const no = ["", undefined, "*/*", "text/html", "text/html, text/markdown", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "text/markdown;q=0.5, text/html", "text/markdown;q=0", "text/*", "application/json"];
  for (const a of yes) assert.equal(prefersMarkdown(a), true, a);
  for (const a of no) assert.equal(prefersMarkdown(a), false, String(a));
  assert.equal(prefersMarkdown("text/markdown, ".repeat(200)), false, "an oversized header is ignored");
});

test("stripMarkdownSuffix only strips a trailing .md", () => {
  assert.equal(stripMarkdownSuffix("/qa/abc.md"), "/qa/abc");
  assert.equal(stripMarkdownSuffix("/qa/abc"), undefined);
  assert.equal(stripMarkdownSuffix(".md"), undefined);
  assert.equal(stripMarkdownSuffix("/qa/a.md.html"), undefined);
});

test("mdText escapes what would change structure and keeps plain text", () => {
  assert.equal(mdText("普通文字，含 a-b 和 1.5"), "普通文字，含 a-b 和 1.5");
  assert.equal(mdText("# 标题"), "\\# 标题");
  assert.equal(mdText("- 项"), "\\- 项");
  assert.equal(mdText("2. 项"), "2\\. 项");
  assert.equal(mdText("> 引用"), "\\> 引用");
  assert.equal(mdText("[点我](http://evil.example)"), "\\[点我\\](http://evil.example)");
  assert.equal(mdText("<script>*x*_y_`z`</script>"), "\\<script\\>\\*x\\*\\_y\\_\\`z\\`\\</script\\>");
  assert.equal(mdText("a\n\n# b"), "a # b", "newlines cannot start a new block");
  assert.equal(mdText("---"), "\\---");
  assert.equal(mdText("#标签 和 -5"), "#标签 和 -5", "not a block marker without a space");
});

for (const [name, path] of PAGES) {
  test(`${name}: Accept: text/markdown and .md both return Markdown with the right headers`, async () => {
    const viaAccept = await visit(path, { headers: MD });
    const viaSuffix = await visit(`${path}.md`);
    for (const { res } of [viaAccept, viaSuffix]) {
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "text/markdown; charset=utf-8");
      assert.match(res.headers.get("vary"), /\bAccept\b/);
      assert.equal(res.headers.get("link"), `<${SITE}${path}>; rel="canonical"`);
      assert.equal(res.headers.get("x-robots-tag"), null, "production is indexable");
    }
    assert.equal(viaAccept.body, viaSuffix.body, "one function, one output");
    const lines = viaAccept.body.split("\n");
    assert.equal(lines[0], `${SITE}${path}`, "the first line is the canonical address");
    assert.match(lines[2], /^# \S/);
    assert.equal(viaAccept.body.match(/^# /gm).length, 1, "exactly one h1");
  });

  test(`${name}: a browser still gets HTML, with Vary: Accept and a link to the Markdown version`, async () => {
    for (const accept of ["text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "*/*", undefined, "text/html, text/markdown"]) {
      const { res, body } = await visit(path, { headers: accept ? { accept } : {} });
      assert.equal(res.status, 200, String(accept));
      assert.match(res.headers.get("content-type"), /^text\/html/);
      assert.match(res.headers.get("vary"), /\bAccept\b/);
      assert.ok(body.includes(`<link rel="alternate" type="text/markdown" href="${SITE}${path}.md" />`), "alternate link");
      assert.ok(body.includes(`<link rel="canonical" href="${SITE}${path}" />`));
    }
  });

  test(`${name}: four User-Agents get byte-identical HTML and Markdown`, async () => {
    const agents = ["Mozilla/5.0 (X11; Linux x86_64) Chrome/130", "GPTBot/1.2", "ClaudeBot/1.0", "Googlebot/2.1"];
    for (const headers of [{}, MD]) {
      const bodies = [];
      for (const ua of agents) bodies.push((await visit(path, { headers: { ...headers, "user-agent": ua } })).body);
      assert.equal(new Set(bodies).size, 1, JSON.stringify(headers));
    }
  });

  test(`${name}: no email, phone or 5+ digit number, and no raw markup, in the Markdown`, async () => {
    const { body: whole } = await visit(`${path}.md`);
    // The canonical line and link targets carry ids (the HTML page links the same ones); the text is what must be clean.
    const body = whole.split("\n").slice(1).join("\n").replace(/\(https?:\/\/[^)]*\)/g, "()");
    assert.doesNotMatch(body, /@|\d{5,}/);
    assert.doesNotMatch(body, /群友小A|群友7|<chunk>|<script/);
    assert.doesNotMatch(whole, /(?<!\\)\[[^\]]*\]\(http:\/\/evil/, "an injected link is not a link");
    assert.doesNotMatch(body, /^#\s不是标题/m, "text cannot make a heading");
  });

  test(`${name}: missing or withdrawn is 404 text/plain; an unreadable origin is 503, not 404`, async () => {
    for (const request of [{ headers: MD }, {}]) {
      const url = request.headers ? path : `${path}.md`;
      const missing = await visit(url, { ...request, state: { qa: "missing", entry: "missing" } });
      assert.equal(missing.res.status, 404);
      assert.match(missing.res.headers.get("content-type"), /^text\/plain/);
      assert.doesNotMatch(missing.body, /缓存|RAG/);
      const down = await visit(url, { ...request, state: { qa: "down", entry: "down" } });
      assert.equal(down.res.status, 503);
      assert.match(down.res.headers.get("content-type"), /^text\/plain/);
      assert.equal(down.res.headers.get("retry-after"), "30");
    }
  });

  test(`${name}: staging Markdown carries noindex too`, async () => {
    const { res } = await visit(`${path}.md`, { envOver: { ROBOTS_NOINDEX: "1" } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
  });

  test(`${name}: a wrong slug is 301 to the canonical address, keeping .md only when it was asked for`, async () => {
    const wrongSlug = path.replace(/-[^-/]+$/, "-old-slug");
    const suffixed = await visit(`${wrongSlug}.md`);
    assert.equal(suffixed.res.status, 301);
    assert.equal(suffixed.res.headers.get("location"), `${path}.md`);
    const accepted = await visit(wrongSlug, { headers: MD });
    assert.equal(accepted.res.status, 301);
    assert.equal(accepted.res.headers.get("location"), path);
    const query = await visit(`${path}.md?utm_source=x`);
    assert.equal(query.res.headers.get("location"), `${path}.md`);
  });

  test(`${name}: HEAD has headers and no body`, async () => {
    const { res, body } = await visit(`${path}.md`, { method: "HEAD" });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/markdown; charset=utf-8");
    assert.equal(body, "");
  });

  test(`${name}: the page text is the same in HTML and Markdown`, async () => {
    const html = (await visit(path)).body;
    const md = (await visit(`${path}.md`)).body;
    const article = /<article[^>]*>([\s\S]*)<\/article>/.exec(html)[1];
    // #1382 之后 HTML 带「提问/回答/相关」小节名和面包屑，并把行内 Markdown 渲染成链接/代码；
    // #795 的出处和日期行只在 HTML 里，同样去掉。两边脱敏用的函数也不同（标点处理略有差异）。所以比较“文字顺序”：HTML 去掉结构文字后，
    // 字母和数字是 Markdown 字母和数字的子序列，且双方都不含联系方式。
    const letters = (t) => [...t.replace(/[^\p{L}\p{N}]/gu, "")];
    const htmlText = textOfHtml(article.replace(/<aside>[\s\S]*?<\/aside>/, "").replace(/<nav[\s\S]*?<\/nav>/, "").replace(/<section><h2>提问<\/h2>[\s\S]*?<\/section>/, "").replace(/<h2>(回答|相关问答)<\/h2>/g, "").replace(/<p id="provenance"[\s\S]*?<\/p>/, ""));
    const mdLetters = letters(textOfMarkdown(md));
    let at = 0;
    for (const ch of letters(htmlText)) {
      at = mdLetters.indexOf(ch, at);
      assert.notEqual(at, -1, `HTML 文字 ${ch} 不在 Markdown 里`);
      at++;
    }
  });
}

test("答案页 Markdown 的结构：标题、要点、各方理由、来源是绝对链接", async () => {
  const { body } = await visit(`${ENTRY_PATH}.md`);
  assert.equal(body, [
    `${SITE}${ENTRY_PATH}`, "",
    "# RAG 切块：\\<chunk\\> 怎么选？邮箱", "",
    "先按段落切，再看召回。", "",
    "## 要点", "", "1. 块 512 token & 重叠 64", "2. \\- 别切断表格", "",
    "## 各方的理由", "", "### 固定长度", "", "- 简单", "", "### 按语义", "", "- 召回好", "",
    "先固定长度", "",
    "## 来源", "", `- [原始讨论 1](${SITE}/qa/${SOURCE})`, "",
  ].join("\n"));
});

test("问答页 Markdown 的结构", async () => {
  const { body } = await visit(`${QA_PATH}.md`);
  assert.equal(body.split("\n").slice(0, 3).join("\n"), `${SITE}${QA_PATH}\n\n# 缓存怎么失效？邮箱 # 不是标题`);
});

test("撤回立即生效：同一个请求，下一次就不再包含", async () => {
  const before = await visit(`${QA_PATH}.md`);
  assert.equal(before.res.status, 200);
  const after = await visit(`${QA_PATH}.md`, { state: { qa: "missing" } });
  assert.equal(after.res.status, 404);
  assert.doesNotMatch(after.body, /缓存/);
});

test("没有登记的页面和其他方法不走 Markdown", async () => {
  const unregistered = await visit("/entries.md");
  assert.equal(unregistered.res.status, 404);
  assert.doesNotMatch(unregistered.res.headers.get("content-type"), /markdown/);
  const post = await visit(`${QA_PATH}.md`, { method: "POST" });
  assert.equal(post.res.status, 405);
  const list = await visit("/entries", { headers: MD });
  assert.match(list.res.headers.get("content-type"), /^text\/html/);
  assert.equal(list.res.headers.get("vary"), null, "only negotiated pages vary on Accept");
});

test("没有 PUBLIC_SITE_URL 时链接用请求自己的源，仍是绝对地址", async () => {
  const { body } = await visit(`${QA_PATH}.md`, { envOver: { PUBLIC_SITE_URL: undefined } });
  assert.equal(body.split("\n")[0], `https://${HOST}${QA_PATH}`);
});

// 去掉标记后只剩文字：HTML 去标签并还原实体，Markdown 去标记、反斜杠转义、第一行的规范地址和链接地址。
function textOfHtml(html) {
  return html.replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, "");
}
function textOfMarkdown(md) {
  return md.split("\n").slice(1).join("\n")
    .replace(/(?<!\\)\[((?:\\.|[^\]\\])*)\]\(https?:\/\/[^)]*\)/g, "$1")
    .replace(/^(#{1,6} |\d+\. |- )/gm, "")
    .replace(/\\([\\`*_<>\[\]#\-+.>])/g, "$1")
    .replace(/\s+/g, "");
}

test("lowInfo 问答页：HTML noindex 且不声明 markdown alternate，.md 响应带 X-Robots-Tag: noindex", async () => {
  const state = { qaItem: qaItem({ lowInfo: true }) };
  const html = await visit(QA_PATH, { state });
  assert.equal(html.res.status, 200);
  assert.match(html.body, /<meta name="robots" content="noindex/);
  assert.doesNotMatch(html.body, /rel="alternate"/);
  for (const [path, headers] of [[`${QA_PATH}.md`, {}], [QA_PATH, MD]]) {
    const md = await visit(path, { state, headers });
    assert.equal(md.res.status, 200);
    assert.equal(md.res.headers.get("x-robots-tag"), "noindex");
  }
  // 普通问答不受影响
  const normal = await visit(`${QA_PATH}.md`);
  assert.equal(normal.res.headers.get("x-robots-tag"), null);
  assert.match((await visit(QA_PATH)).body, /rel="alternate" type="text\/markdown"/);
});
