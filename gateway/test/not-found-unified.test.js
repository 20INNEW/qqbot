// #1361: one 404 page. Every address that finds nothing is the site shell with a real 404 status and noindex;
// clients that are not a browser page keep plain text, and real pages and files are untouched.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

const HOST = "qq.example";
const SHELL = '<!doctype html><html><head><title>夹夹</title></head><body><div id="root"></div></body></html>';
const assets = { fetch: async (req) => new URL(req.url).pathname === "/index.html" ? new Response(SHELL, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("missing", { status: 404 }) };
const env = () => ({ ALLOWED_HOSTS: HOST, ASSETS: assets });
const HTML = { accept: "text/html,application/xhtml+xml" };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function open(path, { headers = HTML, method = "GET", answer } = {}) {
  const dispatch = async (input) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
    if (url.pathname === "/api/public/topics") return json(200, { items: [{ id: "t1", slug: "agent-engineering", name: "A", steps: [] }] });
    if (answer && url.pathname === "/api/public/entries") return answer();
    return json(200, { items: [] });
  };
  const res = await worker.fetch(new Request(`https://${HOST}${path}`, { method, headers }), env(), undefined, { dispatch });
  return { res, body: await res.text() };
}

const isShell404 = (res, body, label) => {
  assert.equal(res.status, 404, label);
  assert.match(res.headers.get("content-type"), /^text\/html/, label);
  assert.match(body, /<div id="root"><\/div>/, label);
  assert.match(res.headers.get("x-robots-tag") ?? "", /noindex/, label);
};

test("an unknown address opened in a browser is the shell with a 404 and noindex", async () => {
  for (const path of ["/doesnotexist", "/%E9%9A%8F%E4%BE%BF%E4%BB%80%E4%B9%88", "/foo/bar/baz", "/qa/doesnotexist", "/qa/", "/topics/nope", "/topics/agent-engineering/nope", "/qaz", "/a"]) {
    const { res, body } = await open(path);
    isShell404(res, body, path);
  }
});

test("a missing answer is the shell with a 404 and noindex", async () => {
  const { res, body } = await open("/a/0a1b2c3d-0000-4000-8000-000000000000-nope", { answer: () => json(404, { error: "x" }) });
  isShell404(res, body, "/a/");
});

test("HEAD on an unknown address is a 404 with html and noindex", async () => {
  const { res } = await open("/doesnotexist", { method: "HEAD" });
  assert.equal(res.status, 404);
  assert.equal((await open("/topics/nope", { method: "HEAD" })).res.status, 404, "HEAD agrees with GET on an unknown folder");
  assert.match(res.headers.get("content-type"), /^text\/html/);
  assert.match(res.headers.get("x-robots-tag") ?? "", /noindex/);
});

test("clients that are not a browser page keep the plain-text 404", async () => {
  for (const headers of [{}, { accept: "application/json" }, { accept: "*/*" }]) {
    const { res, body } = await open("/doesnotexist", { headers });
    assert.equal(res.status, 404);
    assert.match(res.headers.get("content-type"), /^text\/plain/);
    assert.equal(body, "not found");
  }
});

test("files, assets and API paths never become the shell", async () => {
  for (const path of ["/favicon.ico", "/missing.png", "/assets/nope-12345678.js", "/api/internal/x", "/.well-known/nothing"]) {
    const { res, body } = await open(path);
    assert.equal(res.status, 404, path);
    assert.doesNotMatch(body, /id="root"/, path);
  }
});

test("real pages stay 200 and are not marked noindex", async () => {
  for (const path of ["/", "/entries", "/search", "/topics", "/topics/agent-engineering"]) {
    const { res } = await open(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("x-robots-tag"), null, path);
  }
});

test("a POST to an unknown address is still 405", async () => {
  const { res } = await open("/doesnotexist", { method: "POST" });
  assert.equal(res.status, 405);
});
