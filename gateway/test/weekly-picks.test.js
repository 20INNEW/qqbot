// 每周精选公开页（#1208）里不需要 D1 的部分：扫描规则、地址形状、页面的再扫描、路由组没打开时不存在。
// 读 D1 的整条路径在 test/weekly-picks-page.ts（plain node 读不了 src/db 的 TypeScript）。
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { serveWeeklyPage } from "../worker/weekly-page.js";
import { isSpaDocument } from "../lib/spa-routes.js";
import { hasForbiddenIdentity, isWeekDay, looksPrivate, jsonLdScript, parseWeeklyPath, weeklyJsonLd, weeklyView } from "../lib/weekly-picks.js";

const HOST = "staging.example";
const SITE = "https://jiajia.example";
const QA = "/qa/0123abcd-rag-chunking";
const SHELL = `<!doctype html><html><head><title>generic title</title></head><body><div id="root"></div></body></html>`;
const assets = { fetch: async (r) => new URL(r.url).pathname === "/index.html" ? new Response(SHELL, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("missing", { status: 404 }) };
const env = (over = {}) => ({ GATEWAY_KEY: "k", UPSTREAM_ORIGIN: "https://origin.example", ALLOWED_HOSTS: HOST, PUBLIC_SITE_URL: SITE, ASSETS: assets, EDGE_ROUTES: "", ...over });
const req = (p, init = {}) => new Request(`https://${HOST}${p}`, init);

test("the page re-scans what the API returns, so a bad API answer cannot reach the HTML", async () => {
  const bad = { week: "2026-10-19", weekEnd: "2026-10-25", title: "标题", intro: "邮箱 a@b.co", items: [{ title: "条目 80861001", summary: "", path: QA }, { title: "好条目", summary: "", path: QA }] };
  const load = async () => new Response(JSON.stringify({ items: [bad] }), { status: 200 });
  const res = await serveWeeklyPage(req("/weekly/2026-10-19"), { load, shell: async () => new Response(SHELL, { status: 200 }), origin: SITE });
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.equal(html.includes("a@b.co") || html.includes("80861001"), false);
  assert.match(html, /好条目/);
  // A different week than the address asks for is not served under it.
  const other = await serveWeeklyPage(req("/weekly/2026-10-12"), { load, shell: async () => new Response(SHELL, { status: 200 }), origin: SITE });
  assert.equal(other.status, 404);
  // An unsafe title is a missing week.
  const unsafe = await serveWeeklyPage(req("/weekly/2026-10-19"), { load: async () => new Response(JSON.stringify({ items: [{ ...bad, title: "QQ 80861001" }] })), shell: async () => new Response(SHELL, { status: 200 }), origin: SITE });
  assert.equal(unsafe.status, 404);
  // A list row is scanned too, and its link is rebuilt from the week, not trusted.
  const list = await serveWeeklyPage(req("/weekly"), { load: async () => new Response(JSON.stringify({ items: [{ week: "2026-10-19", title: "上周", intro: "", count: 1, path: "https://evil.example" }, { week: "2026-10-12", title: "a@b.co", count: 0 }] })), shell: async () => new Response(SHELL, { status: 200 }), origin: SITE });
  const listHtml = await list.text();
  assert.doesNotMatch(listHtml, /evil\.example|a@b\.co|2026-10-12/);
  assert.match(listHtml, /href="\/weekly\/2026-10-19"/);
});

test("a failed or oversized read leaves the plain shell; the API's 404 is a 404", async () => {
  const shell = async () => new Response(SHELL, { status: 200 });
  for (const load of [async () => new Response("x", { status: 503 }), async () => { throw new Error("down"); }, async () => new Response("{not json", { status: 200 })]) {
    const res = await serveWeeklyPage(req("/weekly"), { load, shell, origin: SITE });
    assert.equal(res.status, 200);
    assert.equal((await res.text()).includes("weekly-ssr"), false);
  }
  assert.equal((await serveWeeklyPage(req("/weekly/2026-10-19"), { load: async () => new Response("{}", { status: 404 }), shell, origin: SITE })).status, 404);
  assert.equal((await serveWeeklyPage(req("/weekly/2026-02-30"), { load: async () => { throw new Error("not asked"); }, shell, origin: SITE })).status, 404);
  const head = await serveWeeklyPage(req("/weekly", { method: "HEAD" }), { load: async () => new Response(JSON.stringify({ items: [] })), shell, origin: SITE });
  assert.equal((await head.text()).includes("weekly-ssr"), false);
});

test("without an origin there is no JSON-LD (its URLs must be absolute) but the page still renders", async () => {
  const res = await serveWeeklyPage(req("/weekly"), { load: async () => new Response(JSON.stringify({ items: [] })), shell: async () => new Response(SHELL, { status: 200 }), origin: "" });
  const html = await res.text();
  assert.match(html, /weekly-ssr/);
  assert.equal(html.includes("ld+json"), false);
});

test("without the public-weekly route group the pages and API do not exist (production stays off)", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => new Response("not found", { status: 404 });
  try {
    for (const group of ["", "public-entries"]) {
      const e = env({ EDGE_ROUTES: group });
      assert.equal((await worker.fetch(req("/weekly"), e)).status, 404, group);
      assert.equal((await worker.fetch(req("/weekly/2026-10-19"), e)).status, 404, group);
      assert.equal((await worker.fetch(req("/api/public/weekly-picks"), e)).status, 404, group);
    }
  } finally { globalThis.fetch = previous; }
});

test("routes: /weekly and /weekly/<day> are SPA documents; other shapes are not", () => {
  for (const p of ["/weekly", "/weekly/2026-10-19"]) assert.equal(isSpaDocument(p), true, p);
  for (const p of ["/weekly/", "/weekly/2026-10-19/x", "/weekly/latest", "/weeklyx"]) assert.equal(isSpaDocument(p), false, p);
  assert.deepEqual(parseWeeklyPath("/weekly"), { kind: "list" });
  assert.deepEqual(parseWeeklyPath("/weekly/2026-10-19"), { kind: "week", week: "2026-10-19" });
});

test("scan rules: contact shapes are caught, technical numbers are not", () => {
  for (const bad of ["a@b.co", "群号 12345", "QQ:1234", "uin=9", "12345", "１２３４５", "1234 5678", "12-34-56", "138.0013.8000", "１３８００１３８０００", "x＠y.com", "x at y dot com", "x[at]y[dot]com", "微信号 abc12345", "wx: abc12345"]) assert.equal(hasForbiddenIdentity(bad), true, bad);
  for (const ok of ["端口 8080", "v1.2.3", "2026-10-19", "0.5", "第 3 周", "2020-2024 年", "GPT-4 与 128k 上下文", "WeChat official account", "微信小程序", "meet at noon"]) assert.equal(hasForbiddenIdentity(ok), false, ok);
  const draft = (items) => JSON.stringify({ title: "t", intro: "", items });
  for (const status of ["pending", "withdrawn", "ready", "insufficient"]) assert.equal(weeklyView({ week: "2026-10-19", status, draft: draft([]) }), undefined, status);
  assert.equal(weeklyView({ week: "2026-10-19", status: "published", draft: "not json" }), undefined);
  assert.equal(weeklyJsonLd(weeklyView({ week: "2026-10-19", status: "published", draft: JSON.stringify({ title: "t", items: "nope" }) }), SITE).mainEntity.numberOfItems, 0);
  // #1210's field names: url is the source path and askedOn the item date.
  const view = weeklyView({ week: "2026-10-19", status: "published", generated_at: "2026-10-26T01:00:00.000Z", draft: draft([{ title: "条目", summary: "摘要", url: QA, askedOn: "2026-10-20", score: 9 }]) });
  assert.deepEqual(view.items, [{ title: "条目", summary: "摘要", path: QA, date: "2026-10-20" }]);
});

test("isWeekDay never throws: impossible months and days are false", () => {
  for (const bad of ["2026-13-45", "2026-00-10", "2026-10-00", "2026-02-30", "0000-00-00", "2026-1-1", 20261019, null, undefined]) assert.equal(isWeekDay(bad), false, String(bad));
  assert.equal(isWeekDay("2026-10-19"), true);
  assert.equal(isWeekDay("2024-02-29"), true);
  assert.equal(isWeekDay("2026-02-29"), false);
});


test("looksPrivate follows #1256: real dates and year ranges are not identifiers, a QQ keyword number always is", () => {
  for (const ok of ["手机 2020-2024 年销量", "2020-2024", "2020-2024 年", "2026-10-27", "2026年10月27日", "10月27日", "20261027"]) assert.equal(looksPrivate(ok), false, ok);
  for (const bad of ["手机/2020-2024", "QQ号号是2026-10-19", "QQ＝2020~2024", "QQ号 20261027", "qq:2026-10-27", "扣扣 12345678", "1234-5678-90", "5678-90", "13800138000", "a@b.co"]) assert.equal(looksPrivate(bad), true, bad);
});
