// 旧精华地址的跳转（#906）：/k/<id> 到迁移后的答案，/knowledge 到推荐列表。
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { picksLocation, knowledgeItemId } from "../worker/legacy-knowledge.js";
import { isSpaDocument } from "../lib/spa-routes.js";

const HOST = "qq.example";
const MIGRATED = "5b0c1d2e-3f40-4152-8637-48596a7b8c9d";
const ANSWER = `knowledge-${MIGRATED}`;
const assets = { fetch: async (r) => new URL(r.url).pathname === "/index.html" ? new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("missing", { status: 404 }) };
const env = (over = {}) => ({ ALLOWED_HOSTS: HOST, ASSETS: assets, ...over });

/** Dispatch stand-in for /api/public/entries?id=: only the migrated answer is public. */
async function visit(path, { init = {}, answer = (id) => id === ANSWER ? 200 : 404, fail = false } = {}) {
  const calls = [];
  const dispatch = async (request) => {
    const u = new URL(request.url);
    calls.push(u.pathname + u.search);
    if (fail) throw new Error("down");
    if (u.pathname !== "/api/public/entries") return new Response("no", { status: 500 });
    const id = u.searchParams.get("id");
    const status = answer(id);
    const body = status === 200 ? { items: [{ id, title: "旧精华", path: `/a/${id}` }], total: 1, page: 1, pageSize: 1 } : { error: "内容暂不可用" };
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  const res = await worker.fetch(new Request(`https://${HOST}${path}`, init), env(), undefined, { dispatch });
  return { res, body: await res.text(), calls };
}

test("/k/<id> is no shell route any more", () => {
  for (const path of ["/k/abc", `/k/${MIGRATED}`, "/knowledge"]) assert.equal(isSpaDocument(path), false, path);
  assert.equal(knowledgeItemId(`/k/${MIGRATED}`), MIGRATED);
  for (const path of ["/k/not_valid", "/k/a/b", "/k/", `/k/${"a".repeat(65)}`]) assert.equal(knowledgeItemId(path), undefined, path);
});

test("a migrated 精华 is 301 to its answer's canonical address, read the way the answer page reads it", async () => {
  const { res, body, calls } = await visit(`/k/${MIGRATED}`);
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), `/a/${ANSWER}`);
  assert.equal(body, "");
  assert.deepEqual(calls, [`/api/public/entries?id=${ANSWER}`]);
  const head = await visit(`/k/${MIGRATED}`, { init: { method: "HEAD" } });
  assert.equal(head.res.status, 301);
  assert.equal(head.res.headers.get("location"), `/a/${ANSWER}`);
});

test("a 精华 with no visible answer is 301 to /topics", async () => {
  for (const id of ["never-migrated", MIGRATED]) {
    const { res } = await visit(`/k/${id}`, { answer: () => 404 });
    assert.equal(res.status, 301, id);
    assert.equal(res.headers.get("location"), "/topics", id);
  }
  // knowledge-<id> longer than an answer id can be: nothing to ask.
  const long = await visit(`/k/${"a".repeat(60)}`);
  assert.equal(long.res.status, 301);
  assert.equal(long.res.headers.get("location"), "/topics");
  assert.deepEqual(long.calls, []);
});

test("a failed lookup is a temporary 302 to the answer address, never a cached 301 to /topics", async () => {
  for (const opts of [{ fail: true }, { answer: () => 503 }]) {
    const { res } = await visit(`/k/${MIGRATED}`, opts);
    assert.equal(res.status, 302, JSON.stringify(opts));
    assert.equal(res.headers.get("location"), `/a/${ANSWER}`);
  }
});

test("/knowledge is 301 to the 推荐 list, keeping only q", async () => {
  assert.equal(picksLocation(""), "/topics?filter=picks");
  assert.equal(picksLocation("?q=%20"), "/topics?filter=picks");
  for (const [path, location] of [
    ["/knowledge", "/topics?filter=picks"],
    ["/knowledge?q=%E7%BC%93%E5%AD%98&page=3", "/topics?filter=picks&q=%E7%BC%93%E5%AD%98"],
    ["/knowledge?page=2", "/topics?filter=picks"],
  ]) {
    const { res, calls } = await visit(path);
    assert.equal(res.status, 301, path);
    assert.equal(res.headers.get("location"), location, path);
    assert.deepEqual(calls, []);
  }
});

test("other methods and other /k/ shapes are not redirected", async () => {
  const post = await visit(`/k/${MIGRATED}`, { init: { method: "POST", body: "x" } });
  assert.equal(post.res.status, 405);
  assert.deepEqual(post.calls, []);
  for (const path of ["/k/not_valid", "/k/a/b"]) assert.equal((await visit(path)).res.status, 404, path);
});
