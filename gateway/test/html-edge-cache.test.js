// 问答页 HTML 的边缘缓存（#1507）：命中、下线/修改后失效、未公开不泄露、读不到不缓存。
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { EDGE_HTML_TTL_S, withEdgeHtml } from "../worker/html-edge-cache.js";
import { serveQaPage } from "../worker/qa-page.js";
import { serveEntryPage } from "../worker/entry-page.js";
import { qaCanonicalPath } from "../lib/qa-permalink.js";
import { entryCanonicalPath } from "../lib/entry-permalink.js";

const HOST = "qq.example";
const ID = "0123456789abcdef01234567";
const CODE = ID.slice(0, 8);
const QUESTION = "缓存怎么失效？";
const PATH = qaCanonicalPath(CODE, QUESTION);
const ENTRY_ID = "0f1e2d3c-4b5a-4968-8776-655443322110";
const ENTRY_PATH = entryCanonicalPath(ENTRY_ID, "切块怎么选");
const SHELL = `<!doctype html><html><head><meta name="description" content="generic" /><title>generic</title></head><body><div id="root"></div></body></html>`;
const shell = async () => new Response(SHELL, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });

/** In-memory Cache API: keys are the request URL, like the Workers cache. */
function fakeCache() {
  const store = new Map();
  return {
    store,
    match: async (req) => { const hit = store.get(new URL(req.url).href); return hit ? hit.clone() : undefined; },
    put: async (req, res) => { store.set(new URL(req.url).href, res.clone()); },
  };
}

/** A D1 stand-in that only knows the revision row(s). */
function fakeDb(state) {
  return {
    prepare: (q) => {
      let args = [];
      return {
        bind(...v) { args = v; return this; },
        first: async () => {
          state.calls?.push({ q, args });
          if (/projection_revisions/.test(q)) {
            if (state.revision === undefined) return null;
            if (typeof state.revision === "object") {
              const domains = args.length ? args : [];
              const c = domains.filter((d) => state.revision[d] !== undefined).length;
              const n = domains.reduce((acc, d) => acc + (state.revision[d] ?? 0), 0);
              return /COUNT\(\*\)/i.test(q) ? { c, n } : { n };
            }
            return /COUNT\(\*\)/i.test(q) ? { c: args.length || 1, n: state.revision } : { n: state.revision };
          }
          return /projection_revision/.test(q) ? (typeof state.revision === "number" ? { n: state.revision } : null) : null;
        },
      };
    },
  };
}

/** What the public API says right now. `data.qa` / `data.entry` null means not public (404). */
function loaders(data, counts) {
  return (path) => {
    if (path.startsWith("/api/public/conversations")) {
      counts.lookups++;
      if (data.fail) return Promise.resolve(new Response("boom", { status: 500 }));
      if (!data.qa) return Promise.resolve(new Response(JSON.stringify({ error: "nope" }), { status: 404, headers: { "content-type": "application/json" } }));
      return Promise.resolve(new Response(JSON.stringify({ items: [{ kind: "qa", id: ID, code: CODE, path: PATH, question: { text: data.qa.q }, answer: { text: data.qa.a } }] }), { status: 200, headers: { "content-type": "application/json" } }));
    }
    counts.lookups++;
    if (data.entryFail) return Promise.resolve(new Response("boom", { status: 500 }));
    if (!data.entry) return Promise.resolve(new Response("{}", { status: 404 }));
    return Promise.resolve(new Response(JSON.stringify({ items: [{ id: ENTRY_ID, path: ENTRY_PATH, title: data.entry.title, conclusion: "先固定长度", points: [], sourceIds: [], relatedIds: [], contributors: [] }] }), { status: 200 }));
  };
}

function setup() {
  const state = { revision: 7 };
  const data = { qa: { q: QUESTION, a: "给键设置过期时间。" }, entry: { title: "切块怎么选" } };
  const counts = { lookups: 0 };
  const cache = fakeCache();
  const sql = fakeDb(state);
  const load = loaders(data, counts);
  const waits = [];
  const ctx = { waitUntil: (p) => waits.push(p) };
  const visit = async (path, { enabled = true, method = "GET" } = {}) => {
    const request = new Request(`https://${HOST}${path}`, { method });
    const isEntry = path.startsWith("/a/");
    const res = await withEdgeHtml(request, {}, ctx, {
      sql, enabled,
      serve: ({ time }) => (isEntry ? serveEntryPage : serveQaPage)(request, { load, shell: () => shell(), origin: "https://jiajia.example", noindex: false, time }),
    });
    const html = await res.text();
    await Promise.all(waits.splice(0));
    return { res, html, state: /edge-cache;dur=[\d.]+;desc="(\w+)"/.exec(res.headers.get("server-timing") ?? "")?.[1] };
  };
  return { state, data, counts, cache, visit };
}

async function withCaches(cache, fn) {
  const previous = globalThis.caches;
  globalThis.caches = { default: cache };
  try { return await fn(); } finally { globalThis.caches = previous; }
}

test("the second visit is a cache hit: no lookup, same HTML, timing exposed", () => {
  const t = setup();
  return withCaches(t.cache, async () => {
    const first = await t.visit(PATH);
    assert.equal(first.state, "miss");
    assert.match(first.html, /缓存怎么失效/);
    assert.match(first.res.headers.get("server-timing"), /revision;dur=.*lookup;dur=.*shell;dur=/s);
    assert.equal(first.res.headers.get("x-qqbot-cacheable"), null, "the internal mark never reaches a visitor");
    const lookups = t.counts.lookups;
    const second = await t.visit(PATH);
    assert.equal(second.state, "hit");
    assert.equal(second.html, first.html);
    assert.equal(t.counts.lookups, lookups, "a hit reads neither the public API nor the shell");
    assert.equal(second.res.status, 200);
    const [entry] = [...t.cache.store.values()];
    assert.equal(entry.headers.get("cache-control"), `public, max-age=${EDGE_HTML_TTL_S}`);
    assert.equal(entry.headers.get("x-qqbot-cacheable"), null);
  });
});

test("a revision bump (edit or offline) drops the old HTML at once, everywhere", () => {
  const t = setup();
  return withCaches(t.cache, async () => {
    await t.visit(PATH);
    t.data.qa = { q: QUESTION, a: "改过的回答。" };
    assert.match((await t.visit(PATH)).html, /给键设置过期时间/, "same revision: the short, bounded wait");
    t.state.revision = 8;
    const after = await t.visit(PATH);
    assert.equal(after.state, "miss");
    assert.match(after.html, /改过的回答/);
    assert.doesNotMatch(after.html, /给键设置过期时间/);
  });
});

test("a Q&A taken offline is never served from cache: 404 after the revision moves, and 404 is not cached", () => {
  const t = setup();
  return withCaches(t.cache, async () => {
    await t.visit(PATH);
    t.data.qa = null;
    t.state.revision = 8;
    const gone = await t.visit(PATH);
    assert.equal(gone.res.status, 404);
    assert.doesNotMatch(gone.html, /给键设置过期时间/);
    const stored = [...t.cache.store.keys()].filter((k) => k.includes("/8/"));
    assert.equal(stored.length, 0, "a 404 is not stored");
    t.data.qa = { q: QUESTION, a: "重新公开。" };
    t.state.revision = 9;
    assert.match((await t.visit(PATH)).html, /重新公开/);
  });
});

test("something that was never public leaves nothing in the cache", () => {
  const t = setup();
  t.data.qa = null;
  t.data.entry = null;
  return withCaches(t.cache, async () => {
    assert.equal((await t.visit(PATH)).res.status, 404);
    assert.equal((await t.visit(ENTRY_PATH)).res.status, 404);
    assert.equal(t.cache.store.size, 0);
  });
});

test("an unreadable lookup (plain shell, 200) is not cached, so a failure does not stick", () => {
  const t = setup();
  t.data.fail = true;
  return withCaches(t.cache, async () => {
    const down = await t.visit(PATH);
    assert.equal(down.res.status, 200);
    assert.doesNotMatch(down.html, /缓存怎么失效/);
    assert.equal(t.cache.store.size, 0);
    t.data.fail = false;
    assert.match((await t.visit(PATH)).html, /缓存怎么失效/);
  });
});

test("an unreadable answer page is 503 and is not stored under the page cache key", () => {
  const t = setup();
  t.data.entryFail = true;
  return withCaches(t.cache, async () => {
    const down = await t.visit(ENTRY_PATH);
    assert.equal(down.res.status, 503);
    assert.equal(down.html, "答案暂时不可用");
    assert.equal(down.res.headers.get("cache-control"), "no-store");
    assert.equal(down.res.headers.get("cdn-cache-control"), "no-store");
    assert.equal(down.res.headers.get("retry-after"), "30");
    assert.equal(t.cache.store.size, 0);
    t.data.entryFail = false;
    const back = await t.visit(ENTRY_PATH);
    assert.equal(back.res.status, 200);
    assert.match(back.html, /切块怎么选/);
  });
});

test("answer pages (/a/) are cached the same way and invalidated by the revision", () => {
  const t = setup();
  return withCaches(t.cache, async () => {
    assert.equal((await t.visit(ENTRY_PATH)).state, "miss");
    const hit = await t.visit(ENTRY_PATH);
    assert.equal(hit.state, "hit");
    assert.match(hit.html, /切块怎么选/);
    t.data.entry = null;
    t.state.revision = 8;
    assert.equal((await t.visit(ENTRY_PATH)).res.status, 404);
  });
});

test("bypass: no revision, projection still on the origin, a query string, or HEAD", () => {
  const t = setup();
  return withCaches(t.cache, async () => {
    t.state.revision = undefined;
    assert.equal((await t.visit(PATH)).state, "bypass");
    t.state.revision = 7;
    assert.equal((await t.visit(PATH, { enabled: false })).state, "bypass");
    assert.equal((await t.visit(`${PATH}?utm=1`)).state, "bypass");
    assert.equal((await t.visit(PATH, { method: "HEAD" })).state, "bypass");
    assert.equal(t.cache.store.size, 0);
  });
});

test("the Worker route: with a valid DB revision, the rendered entry page is cached at the edge", async () => {
  const cache = fakeCache();
  const dispatch = async (request) => {
    const u = new URL(request.url);
    if (u.pathname === "/api/public/entries") return new Response(JSON.stringify({ items: [{ id: ENTRY_ID, path: ENTRY_PATH, title: "切块怎么选", conclusion: "先固定长度", points: [], sourceIds: [], relatedIds: [], contributors: [] }] }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response("no", { status: 500 });
  };
  await withCaches(cache, async () => {
    const env = { ALLOWED_HOSTS: HOST, PUBLIC_SITE_URL: "https://jiajia.example/", DB: fakeDb({ revision: 3 }), ASSETS: { fetch: async (r) => (new URL(r.url).pathname === "/index.html" ? shell() : new Response("missing", { status: 404 })) } };
    const res = await worker.fetch(new Request(`https://${HOST}${ENTRY_PATH}`), env, { waitUntil() {} }, { dispatch });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /切块怎么选/);
    assert.match(res.headers.get("server-timing"), /edge-cache;dur=0\.0;desc="miss"/);
    assert.equal(cache.store.size, 1);
  });
});

test("domain-scoped revisions: bumping messages does not invalidate /a/ entries cache, and vice versa", async () => {
  const revision = { messages: 1, entries: 1, topics: 1, meta: 1 };
  const calls = [];
  const t = setup();
  const sql = fakeDb({ revision, calls });
  const load = loaders(t.data, t.counts);
  const waits = [];
  const ctx = { waitUntil: (p) => waits.push(p) };
  const visit = async (path) => {
    const request = new Request(`https://${HOST}${path}`);
    const isEntry = path.startsWith("/a/");
    const res = await withEdgeHtml(request, {}, ctx, {
      sql, enabled: true,
      serve: ({ time }) => (isEntry ? serveEntryPage : serveQaPage)(request, { load, shell: () => shell(), origin: "https://jiajia.example", noindex: false, time }),
    });
    const html = await res.text();
    await Promise.all(waits.splice(0));
    return { html, state: /edge-cache;dur=[\d.]+;desc="(\w+)"/.exec(res.headers.get("server-timing") ?? "")?.[1] };
  };
  await withCaches(t.cache, async () => {
    assert.equal((await visit(PATH)).state, "miss");
    assert.equal((await visit(ENTRY_PATH)).state, "miss");
    revision.messages++;
    assert.equal((await visit(PATH)).state, "miss");
    assert.equal((await visit(ENTRY_PATH)).state, "hit");
    revision.entries++;
    assert.equal((await visit(PATH)).state, "hit");
    assert.equal((await visit(ENTRY_PATH)).state, "miss");
    assert.ok(calls.some((c) => /projection_revisions/.test(c.q) && c.args.includes("entries")));
    assert.ok(calls.some((c) => /projection_revisions/.test(c.q) && c.args.includes("messages")));
  });
});
