import test from "node:test";
import assert from "node:assert/strict";
import { applyQaDocument, esc, qaArticle } from "../lib/qa-document.js";
import { jsonLdScript, link, list, renderPage, text } from "../lib/page-document.js";
import { LIST_TIMEOUT_MS, finishPage, loadPublic, loadPublicCached } from "../worker/page-render.js";
import { clearProjectionCache } from "../worker/projection-cache.js";

const SHELL = `<!doctype html><html><head><meta name="description" content="generic" /><title>generic</title></head><body><div id="root"></div></body></html>`;
const json = (body, status = 200, type = "application/json") => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": type } });
const NASTY = `</script><script>alert(1)</script> "引号" 'x' & <b>\n换行\u2028\u2029`;

test("renderPage escapes title, description, h1, body helpers and JSON-LD", () => {
  const html = renderPage(SHELL, {
    title: NASTY, description: NASTY, canonical: "https://s.example/x?a=1&b=\"2\"", h1: NASTY,
    body: `<p>${text(NASTY)}</p>${list([text(NASTY), link("/qa/abc", NASTY), link("javascript:alert(1)", "bad")])}`,
    jsonLd: { "@context": "https://schema.org", name: NASTY, url: "https://s.example/" },
    alternates: [{ href: "/x.md\"><script>", type: "text/markdown" }],
  });
  assert.equal((html.match(/<script/gi) ?? []).length, 1, "only the JSON-LD script exists");
  assert.equal((html.match(/<\/script>/gi) ?? []).length, 1);
  assert.ok(!html.includes("<b>"));
  assert.ok(!/[\u2028\u2029]/.test(html));
  assert.ok(!html.includes('href="javascript:'));
  const ld = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1];
  assert.equal(JSON.parse(ld).name.includes("</script>"), true, "round-trips as data");
  assert.ok(!/[<>&]/.test(ld));
  assert.equal((html.match(/<h1/g) ?? []).length, 1);
  assert.match(html, /<title>[^<]*<\/title>/);
});

test("renderPage strips emails, phone numbers and 5+ digit numbers everywhere", () => {
  const dirty = "联系 person@example.com 手机 13800138000 号码 80861001";
  const html = renderPage(SHELL, { title: dirty, description: dirty, canonical: "/p", h1: dirty, body: `<p>${text(dirty)}</p>`, jsonLd: { name: dirty, items: [dirty] } });
  for (const bad of ["person@example.com", "13800138000", "80861001", "example.com"]) assert.ok(!html.includes(bad), bad);
  assert.ok(!/\d{5,}/.test(html.replace(/\\u\d+/g, "")));
});

test("renderPage is the same for any User-Agent (it never reads one)", async () => {
  const page = { title: "t", description: "d", canonical: "/p", h1: "h", body: "<p>x</p>" };
  const bodies = [];
  for (const ua of ["Mozilla/5.0", "GPTBot/1.0", "ClaudeBot/1.0", "Googlebot/2.1"]) {
    const req = new Request("https://s.example/p", { headers: { "user-agent": ua } });
    const res = await finishPage(req, { kind: "found", data: 1 }, { shell: async () => new Response(SHELL, { status: 200 }), build: (shell) => renderPage(shell, page) });
    bodies.push(await res.text());
  }
  assert.equal(new Set(bodies).size, 1);
  assert.ok(bodies[0].includes('<div id="root"><article'));
});

test("loadPublic: found, missing, unknown (5xx, 429, bad shape, oversize, throw)", async () => {
  const ok = (v) => ({ validate: (j) => j.items?.[0] ?? v });
  assert.deepEqual(await loadPublic(async () => json({ items: [{ a: 1 }] }), "/x", ok()), { kind: "found", data: { a: 1 } });
  assert.deepEqual(await loadPublic(async () => json({ error: "no" }, 404), "/x"), { kind: "missing" });
  assert.deepEqual(await loadPublic(async () => new Response("nf", { status: 404 }), "/x", { missingNeedsJson: true }), { kind: "unknown" });
  for (const res of [json("", 500), json("", 429), json("not json"), json({ items: [] }, 200)]) {
    assert.equal((await loadPublic(async () => res, "/x", { validate: (j) => j.items?.[0] })).kind, "unknown");
  }
  assert.equal((await loadPublic(async () => json("x".repeat(100)), "/x", { bodyMax: 10 })).kind, "unknown");
  assert.equal((await loadPublic(async () => { throw new Error("boom"); }, "/x")).kind, "unknown");
});

test("loadPublic detail names the failure, and callers that omit it still get a bare unknown", async () => {
  const detail = { detail: true, validate: (j) => j.items?.[0] };
  assert.deepEqual(await loadPublic(async () => json({ items: [{ a: 1 }] }), "/x", detail), { kind: "found", data: { a: 1 } });
  assert.deepEqual(await loadPublic(async () => json({}, 404), "/x", { detail: true }), { kind: "missing" });
  assert.deepEqual(await loadPublic(async () => json("", 503), "/x", detail), { kind: "unknown", reason: "status", status: 503 });
  assert.deepEqual(await loadPublic(async () => json("", 429), "/x", detail), { kind: "unknown", reason: "status", status: 429 });
  assert.deepEqual(await loadPublic(async () => json("nope"), "/x", detail), { kind: "unknown", reason: "invalid" });
  assert.deepEqual(await loadPublic(async () => json({ items: [] }), "/x", detail), { kind: "unknown", reason: "invalid" });
  assert.deepEqual(await loadPublic(async () => json("x".repeat(100)), "/x", { detail: true, bodyMax: 10 }), { kind: "unknown", reason: "oversize" });
  assert.deepEqual(await loadPublic(async () => { throw new Error("boom"); }, "/x", { detail: true }), { kind: "unknown", reason: "throw" });
  const started = Date.now();
  assert.deepEqual(await loadPublic(() => new Promise(() => {}), "/x", { detail: true, timeoutMs: 30 }), { kind: "unknown", reason: "timeout" });
  assert.ok(Date.now() - started < 500);
  assert.deepEqual(await loadPublic(async () => json("", 500), "/x"), { kind: "unknown" });
});

test("loadPublic times out at the list default 1.2s and falls back with status 200", async () => {
  assert.equal(LIST_TIMEOUT_MS, 1200);
  const hang = () => new Promise(() => {});
  const started = Date.now();
  const found = await loadPublic(hang, "/x", { timeoutMs: 40 });
  assert.equal(found.kind, "unknown");
  assert.ok(Date.now() - started < 500);
  const res = await finishPage(new Request("https://s.example/"), found, { shell: async () => new Response(SHELL, { status: 200 }), build: () => { throw new Error("must not build"); } });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), SHELL);
});

test("finishPage: missing is 404 and calls the 404 page hook; HEAD and non-200 shells pass through", async () => {
  const shell = async () => new Response(SHELL, { status: 200, headers: { "content-type": "text/html" } });
  const plain = await finishPage(new Request("https://s.example/"), { kind: "missing" }, { shell, build: () => "" });
  assert.equal(plain.status, 404);
  assert.equal(await plain.text(), SHELL);
  let seen;
  const custom = await finishPage(new Request("https://s.example/"), { kind: "missing" }, { shell, build: () => "", notFound: async (res) => { seen = res.status; return new Response("<p>gone</p>", { headers: { "content-type": "text/html" } }); } });
  assert.equal(seen, 200);
  assert.equal(custom.status, 404);
  assert.equal(await custom.text(), "<p>gone</p>");
  const head = await finishPage(new Request("https://s.example/", { method: "HEAD" }), { kind: "found", data: 1 }, { shell, build: () => "X" });
  assert.equal(await head.text(), SHELL);
  const bad = await finishPage(new Request("https://s.example/"), { kind: "found", data: 1 }, { shell: async () => new Response("e", { status: 503 }), build: () => "X" });
  assert.equal(bad.status, 503);
});

function fakeSql(state) {
  return {
    prepare: (q) => ({
      bind(...args) { state.calls?.push({ q, args }); return this; },
      first: async () => (/COUNT\(\*\)/i.test(q) ? { c: 1, n: state.n } : { n: state.n }),
    }),
  };
}

test("loadPublicCached forwards domain to projection_revisions lookup", async () => {
  clearProjectionCache();
  const state = { n: 5, calls: [] };
  const sql = fakeSql(state);
  const res = await loadPublicCached(sql, "meta-key", async () => json({ items: [{ ok: true }] }), "/meta", { validate: (j) => j.items?.[0] }, "meta");
  assert.equal(res.kind, "found");
  assert.ok(state.calls.some((c) => /WHERE domain = \?/.test(c.q) && c.args[0] === "meta"));
});

test("loadPublicCached reuses data per revision, refetches after a write, never caches unknown", async () => {
  clearProjectionCache();
  const state = { n: 1 };
  const sql = fakeSql(state);
  let calls = 0;
  let withdrawn = false;
  const load = async () => { calls++; return withdrawn ? json({}, 404) : json({ items: [{ t: "hi" }] }); };
  const opts = { validate: (j) => j.items?.[0] };
  assert.equal((await loadPublicCached(sql, "k", load, "/x", opts)).kind, "found");
  assert.equal((await loadPublicCached(sql, "k", load, "/x", opts)).kind, "found");
  assert.equal(calls, 1, "second request is served from the cache");
  withdrawn = true; state.n = 2; // withdrawal bumps projection_revision
  assert.equal((await loadPublicCached(sql, "k", load, "/x", opts)).kind, "missing");
  assert.equal(calls, 2, "withdrawal takes effect on the next request");
  let flaky = 0;
  const bad = async () => { flaky++; return json("", 500); };
  state.n = 3;
  await loadPublicCached(sql, "u", bad, "/x", opts);
  await loadPublicCached(sql, "u", bad, "/x", opts);
  assert.equal(flaky, 2, "unknown is not cached");
});

test("applyQaDocument treats visitor $ sequences as literal text", () => {
  const dollars = [`价格是 $& 美元，还是 $<10 的情况`, "含 $` 和 $' 与 $\" 以及 $1 $$ $>"];
  for (const q of dollars) {
    for (const shell of [SHELL, `<!doctype html><html><head><title>t</title><meta name="description" content="d" /><link rel="canonical" href="/x" /></head><body><div id="root"></div></body></html>`]) {
      const html = applyQaDocument(shell, { title: q, description: q, canonical: `https://example.com/qa/${q}`, article: qaArticle(q, q), noindex: true });
      assert.equal(html.match(/<!doctype html>/gi).length, 1);
      assert.equal(html.match(/<title>/g).length, 1);
      assert.equal(html.match(/<link rel="canonical"/g).length, 1);
      assert.ok(html.includes(`<title>${esc(q)}</title>`));
      assert.ok(html.includes(`<meta name="description" content="${esc(q)}" />`));
      assert.ok(html.includes(`<meta property="og:title" content="${esc(q)}" />`));
      assert.ok(html.includes(`<link rel="canonical" href="https://example.com/qa/${esc(q)}" />`));
      assert.ok(html.includes(`line-height:1.35">${esc(q)}</h1>`));
    }
  }
});
