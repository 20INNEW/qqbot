import test from "node:test";
import { clearInterviewCatalogCache } from "../lib/interview-catalog.js";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { renderLlmsTxt } from "../worker/llms.js";
import { isSitemapPath, SITEMAP_PAGES } from "../worker/sitemap.js";
import { isSpaDocument } from "../lib/spa-routes.js";
import { MCP_PATH } from "../lib/mcp-guide.js";
import { SKILL_PATHS } from "../lib/agent-skills.js";
import TOOLS from "../vendor/jiajia-mcp/tools.json" with { type: "json" };

const HOST = "qq.example";
const SITE = "https://jiajia.example";
const env = (over = {}) => ({ ALLOWED_HOSTS: HOST, PUBLIC_SITE_URL: `${SITE}/`, ASSETS: { fetch: async () => new Response("missing", { status: 404 }) }, ...over });
const req = (path, init = {}) => new Request(`https://${HOST}${path}`, init);
const TOPICS = { items: [{ slug: "rag", name: "RAG 邮箱 a@b.example 8086100123", steps: [{ slug: "basics", name: "入门" }] }, { slug: "Bad Slug" }] };

async function withOrigin(topics, fn) {
  clearInterviewCatalogCache();
  const calls = [];
  const dispatch = async (request) => {
    const u = new URL(request.url);
    calls.push(u.pathname);
    return u.pathname === "/api/public/topics" && topics ? Response.json(topics) : new Response("down", { status: 502 });
  };
  return { out: await fn(dispatch), calls };
}

test("llms.txt lists the public pages and topic folders by canonical address", async () => {
  const { out: res } = await withOrigin(TOPICS, (dispatch) => worker.fetch(req("/llms.txt"), env(), undefined, { dispatch }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^text\/plain/);
  const body = await res.text();
  assert.match(body, /^# 夹夹/);
  for (const path of SITEMAP_PAGES) assert.ok(body.includes(`(${SITE}${path})`), path);
  assert.ok(body.includes(`(${SITE}/topics/rag)`) && body.includes(`(${SITE}/topics/rag/basics)`));
  assert.ok(body.includes(`(${SITE}/sitemap.xml)`));
  assert.ok(!body.includes("Bad Slug"));
});

test("llms.txt carries no email, phone or 5+ digit number, even when topic names do", async () => {
  const { out: res } = await withOrigin(TOPICS, (dispatch) => worker.fetch(req("/llms.txt"), env(), undefined, { dispatch }));
  const body = await res.text();
  assert.ok(!/@/.test(body));
  assert.ok(!/\d{5,}/.test(body));
});

test("llms.txt is byte-identical for different User-Agents", async () => {
  const bodies = [];
  for (const ua of ["Mozilla/5.0", "GPTBot/1.1", "ClaudeBot/1.0", "Googlebot/2.1"]) {
    const { out } = await withOrigin(TOPICS, async (dispatch) => (await worker.fetch(req("/llms.txt", { headers: { "user-agent": ua } }), env(), undefined, { dispatch })).text());
    bodies.push(out);
  }
  assert.equal(new Set(bodies).size, 1);
});

test("llms.txt falls back to the fixed pages when topics cannot be read, still 200", async () => {
  const { out: res } = await withOrigin(null, (dispatch) => worker.fetch(req("/llms.txt"), env(), undefined, { dispatch }));
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.equal(body, renderLlmsTxt(SITE, []));
  assert.ok(!body.includes("## 话题"));
});

const utcDay = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test("llms.txt links the latest weekly while it is fresh, and omits a stale or unreadable one (#1672)", async () => {
  const to = utcDay(-1), from = utcDay(-7);
  const weekly = { items: [{ kind: "weekly", date: to, from, to, publicId: `weekly-${from}-${to}` }] };
  const fresh = await withReports(weekly);
  assert.ok(fresh.includes(`${SITE}/reports/weekly-${from}-${to}`));
  assert.ok(!/@/.test(fresh));
  const oldTo = utcDay(-40), oldFrom = utcDay(-46);
  const stale = await withReports({ items: [{ kind: "weekly", date: oldTo, from: oldFrom, to: oldTo, publicId: `weekly-${oldFrom}-${oldTo}` }] });
  assert.ok(!stale.includes("/reports/weekly-"));
  assert.equal(await withReports(null), renderLlmsTxt(SITE, []));
});

async function withReports(reports) {
  const dispatch = async (request) => {
    const u = new URL(request.url);
    if (u.pathname === "/api/public/topics") return Response.json({ items: [] });
    if (u.pathname === "/api/public/reports") return reports ? Response.json(reports) : new Response("down", { status: 502 });
    return new Response("down", { status: 502 });
  };
  return await (await worker.fetch(req("/llms.txt"), env(), undefined, { dispatch })).text();
}

test("a withdrawn topic disappears on the next request", async () => {
  const first = await withOrigin(TOPICS, async (dispatch) => (await worker.fetch(req("/llms.txt"), env(), undefined, { dispatch })).text());
  const second = await withOrigin({ items: [] }, async (dispatch) => (await worker.fetch(req("/llms.txt"), env(), undefined, { dispatch })).text());
  assert.ok(first.out.includes("/topics/rag"));
  assert.ok(!second.out.includes("/topics/rag"));
});

test("staging has no llms.txt and reads nothing; non-GET is 405; HEAD has no body", async () => {
  const staging = await withOrigin(TOPICS, (dispatch) => worker.fetch(req("/llms.txt"), env({ ROBOTS_NOINDEX: "1" }), undefined, { dispatch }));
  assert.equal(staging.out.status, 404);
  assert.equal(staging.out.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(staging.calls.length, 0);
  assert.equal((await worker.fetch(req("/llms.txt", { method: "POST" }), env())).status, 405);
  const { out: head } = await withOrigin(TOPICS, (dispatch) => worker.fetch(req("/llms.txt", { method: "HEAD" }), env(), undefined, { dispatch }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("llms.txt has the MCP section (endpoint, login, docs, every tool) only where /mcp is on (#1188, #1621)", async () => {
  const on = await withOrigin(TOPICS, async (dispatch) => (await worker.fetch(req("/llms.txt"), env({ MCP_ENABLED: "1" }), undefined, { dispatch })).text());
  assert.match(on.out, /^## MCP$/m);
  assert.match(on.out, /https:\/\/[^\s)]+\/mcp\)/);
  assert.match(on.out, /https:\/\/[^\s)]+\/mcp\.md\)/);
  assert.match(on.out, /需要登录/);
  assert.doesNotMatch(on.out, /github\.com\/Joye-Co\/jiajia-mcp/);
  assert.match(on.out, /\[协议文档\]\(https:\/\/[^)\s]+\/mcp#docs\)/);
  assert.match(on.out, /\/\.well-known\/agent-skills\/index\.json/);
  assert.match(on.out, /不替代上面的 MCP 连接/);
  const anchors = [...on.out.matchAll(/\/mcp#([a-z]+)\)/g)].map((m) => m[1]);
  assert.deepEqual(anchors, ["docs", "clients", "quota", "privacy"], "each intro anchor once");
  assert.match(on.out, /先用 `search` 找摘要，再用对应的 `get_\*` 读全文，引用时带上结果里的 `url`/);
  for (const tool of TOOLS.tools) assert.match(on.out, new RegExp(`^- \`${tool.name}\`：${tool.title}$`, "m"), tool.name);
  assert.doesNotMatch(on.out, /@|\d{5,}/);
  const agents = ["Mozilla/5.0", "GPTBot/1.1", "ClaudeBot/1.0", "Googlebot/2.1"];
  const bodies = [];
  for (const ua of agents) {
    const { out } = await withOrigin(TOPICS, async (dispatch) => (await worker.fetch(req("/llms.txt", { headers: { "user-agent": ua } }), env({ MCP_ENABLED: "1" }), undefined, { dispatch })).text());
    bodies.push(out);
  }
  assert.equal(new Set(bodies).size, 1);
  const off = await withOrigin(TOPICS, async (dispatch) => (await worker.fetch(req("/llms.txt"), env(), undefined, { dispatch })).text());
  assert.doesNotMatch(off.out, /## MCP/);
  for (const tool of TOOLS.tools) assert.doesNotMatch(off.out, new RegExp(`\`${tool.name}\``));
});

test("llms.txt get_interview says to use search when no interview is published (#1697)", async () => {
  const hint = "目前还没有公开面经，找面试经验请先用 `search`。";
  const listed = async (interviews) => {
    clearInterviewCatalogCache();
    const dispatch = async (request) => {
      const u = new URL(request.url);
      if (u.pathname === "/api/public/topics") return Response.json({ items: [] });
      if (u.pathname === "/api/public/interviews") return interviews === undefined ? new Response("down", { status: 502 }) : Response.json(interviews);
      return new Response("down", { status: 502 });
    };
    return await (await worker.fetch(req("/llms.txt"), env({ MCP_ENABLED: "1" }), undefined, { dispatch })).text();
  };
  const none = await listed({ items: [], total: 0 });
  assert.match(none, /^- `get_interview`：读取面经全文。目前还没有公开面经，找面试经验请先用 `search`。$/m);
  for (const tool of TOOLS.tools) {
    if (tool.name === "get_interview") continue;
    assert.match(none, new RegExp(`^- \`${tool.name}\`：${tool.title}$`, "m"), tool.name);
  }
  const some = await listed({ items: [{ id: "iv1" }], total: 1 });
  assert.match(some, /^- `get_interview`：读取面经全文$/m);
  assert.doesNotMatch(some, new RegExp(hint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  const unread = await listed(undefined);
  assert.match(unread, /^- `get_interview`：读取面经全文$/m);
  assert.doesNotMatch(unread, /目前还没有公开面经/);
});

// 常见自动链接从 https:// 吃到空白，全角括号、冒号不算结束符。末尾 ASCII 标点再剥掉。
const FULLWIDTH = /[\u3000-\u303F\uFF00-\uFFEF]/;
const autolinkUrls = (text) => [...text.matchAll(/https?:\/\/\S+/g)].map((m) => m[0].replace(/[!"'),.:;>?\]}]+$/g, ""));

/** 页面路由表（spa-routes）、MCP 与 Markdown、skill 发现、sitemap、robots。 */
function routeKnown(pathname) {
  return isSpaDocument(pathname)
    || pathname === MCP_PATH
    || pathname === `${MCP_PATH}.md`
    || SKILL_PATHS.includes(pathname)
    || isSitemapPath(pathname)
    || pathname === "/robots.txt";
}

function assertLlmsUrls(body) {
  const urls = autolinkUrls(body);
  assert.ok(urls.length >= 8, `expected several urls, got ${urls.length}`);
  for (const url of urls) {
    assert.equal(FULLWIDTH.test(url), false, url);
    const parsed = new URL(url);
    assert.equal(parsed.origin, SITE, url);
    assert.equal(parsed.username, "", url);
    assert.equal(routeKnown(parsed.pathname), true, `${url} -> ${parsed.pathname}`);
  }
}

async function llmsBody({ reports = null, mcp = false } = {}) {
  clearInterviewCatalogCache();
  const dispatch = async (request) => {
    const u = new URL(request.url);
    if (u.pathname === "/api/public/topics") return Response.json(TOPICS);
    if (u.pathname === "/api/public/reports") return reports ? Response.json(reports) : new Response("down", { status: 502 });
    return new Response("down", { status: 502 });
  };
  return await (await worker.fetch(req("/llms.txt"), env(mcp ? { MCP_ENABLED: "1" } : {}), undefined, { dispatch })).text();
}

test("llms.txt urls have no fullwidth punctuation and each path is on the route table (#1696)", async () => {
  const to = utcDay(-1), from = utcDay(-7);
  const weekly = { items: [{ kind: "weekly", date: to, from, to, publicId: `weekly-${from}-${to}` }] };
  const on = await llmsBody({ reports: weekly, mcp: true });
  const off = await llmsBody({ reports: weekly, mcp: false });
  for (const body of [on, off]) assertLlmsUrls(body);
  for (const body of [on, off]) {
    assert.match(body, /\[周报[^\]]*\]\(https:\/\/jiajia\.example\/reports\)/);
    assert.match(body, /\/reports\/<publicId>/);
    assert.match(body, /\[站内搜索[^\]]*\]\(https:\/\/jiajia\.example\/search\)/);
    assert.match(body, /\/search\?q=<关键词>/);
  }
  assert.ok(on.includes(`${SITE}/reports/weekly-${from}-${to}`));
  assert.doesNotMatch(on, /https:\/\/\S*\/mcp（/);
  assert.doesNotMatch(on, /index\.json（/);
  assert.match(on, /不替代上面的 MCP 连接/);
  assert.ok(on.includes(`${SITE}/.well-known/agent-skills/index.json`));
  assert.doesNotMatch(off, /## MCP/);
});
