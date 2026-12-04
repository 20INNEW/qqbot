// #791: a /qa/ address nobody has is a 404 with the same shell; a lookup that fails stays a 200.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

const HOST = "qq.example";
const CODE = "0123abcd";
const SHELL = '<!doctype html><html><head><title>夹夹</title></head><body><div id="root"></div></body></html>';
const assets = { fetch: async (req) => new URL(req.url).pathname === "/index.html" ? new Response(SHELL, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("missing", { status: 404 }) };
const env = (over = {}) => ({ ALLOWED_HOSTS: HOST, ASSETS: assets, ...over });

const json404 = () => new Response('{"error":"内容暂不可用"}', { status: 404, headers: { "content-type": "application/json; charset=utf-8" } });

async function open(path, { api = json404, method = "GET" } = {}) {
  const calls = [];
  const dispatch = async (request) => {
    const url = new URL(request.url);
    calls.push(url.pathname + url.search);
    return url.pathname === "/api/public/conversations" ? api(request.signal) : new Response("no", { status: 404 });
  };
  const res = await worker.fetch(new Request(`https://${HOST}${path}`, { method }), env(), undefined, { dispatch });
  return { res, html: await res.text(), calls };
}

test("an unknown short code is a 404 that still carries the shell", async () => {
  const { res, html, calls } = await open(`/qa/${CODE}-whatever`);
  assert.equal(res.status, 404);
  assert.match(res.headers.get("content-type"), /text\/html/);
  assert.match(html, /<div id="root"><\/div>/);
  assert.deepEqual(calls, [`/api/public/conversations?id=${CODE}`]);
});

test("HEAD on an unknown short code is a 404 too", async () => {
  const { res } = await open(`/qa/${CODE}-whatever`, { method: "HEAD" });
  assert.equal(res.status, 404);
});

test("an unknown old 24-hex address is a 404", async () => {
  const id = "0123456789abcdef01234567";
  const { res, calls } = await open(`/qa/${id}`);
  assert.equal(res.status, 404);
  assert.equal(calls.at(-1), `/api/public/conversations?id=${id}`);
});

test("a lookup that fails or is refused keeps the 200 shell", async () => {
  for (const api of [
    () => new Response('{"error":"公开内容暂不可用"}', { status: 503, headers: { "content-type": "application/json" } }),
    () => new Response('{"error":"请求过于频繁"}', { status: 429, headers: { "content-type": "application/json" } }),
    () => new Response("not found", { status: 404, headers: { "content-type": "text/plain" } }),
    () => { throw new TypeError("network"); },
  ]) {
    const { res, html } = await open(`/qa/${CODE}-whatever`, { api });
    assert.equal(res.status, 200);
    assert.match(html, /<div id="root"><\/div>/);
  }
});

test("a conversation lookup that times out keeps the 200 shell", async () => {
  const { res } = await open(`/qa/${CODE}-whatever`, {
    // Settles only when the Worker gives up and aborts, like a real fetch.
    api: (signal) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
  });
  assert.equal(res.status, 200);
});

test("when the lookup returns 502, the shell stays 200", async () => {
  const { res, calls } = await open(`/qa/${CODE}-whatever`, { api: () => new Response("down", { status: 502 }) });
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [`/api/public/conversations?id=${CODE}`]);
});
