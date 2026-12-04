// #869: the site Worker's release-note hand-off. It checks the key and forwards to the group Worker's binding;
// it never proxies to the origin and never answers anything but a status. Synthetic hosts, keys and groups only.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { handleReleaseAnnounce } from "../worker/release-announce.js";
import { RELEASE_ANNOUNCE_JOB_PATH, RELEASE_ANNOUNCE_KEY_HEADER, RELEASE_ANNOUNCE_PATH, releaseAnswer } from "../../src/release-announcement-protocol.js";

const HOST = "qq.example";
const KEY = "r".repeat(40);
const BODY = JSON.stringify({ releaseId: "release-1", text: "新增功能现在会通过简短群公告提醒大家。", commit: "a".repeat(40), groupId: 20002 });

function jobs(answer = { status: "sent" }, status = 200) {
  const calls = [];
  return {
    calls,
    fetch: async (request) => {
      calls.push({ url: request.url, method: request.method, body: await request.text(), headers: Object.fromEntries(request.headers) });
      return new Response(typeof answer === "string" ? answer : JSON.stringify(answer), { status });
    },
  };
}
const env = (over = {}) => ({ ALLOWED_HOSTS: HOST, RELEASE_ANNOUNCE_KEY: KEY, GROUP_JOBS: jobs(), UPSTREAM_ORIGIN: "https://origin.example", GATEWAY_KEY: "k", ...over });
const post = (headers = {}, body = BODY, host = HOST) => new Request(`https://${host}${RELEASE_ANNOUNCE_PATH}`, { method: "POST", headers: { "content-type": "application/json", [RELEASE_ANNOUNCE_KEY_HEADER]: KEY, ...headers }, body });

test("forwards the body unchanged to the group Worker and answers its status only", async () => {
  const group = jobs({ status: "sent", reason: "already", messageId: "should-not-pass", text: "x" });
  const res = await handleReleaseAnnounce(post(), env({ GROUP_JOBS: group }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: "sent", reason: "already" });
  assert.equal(group.calls.length, 1);
  assert.equal(new URL(group.calls[0].url).pathname, RELEASE_ANNOUNCE_JOB_PATH);
  assert.equal(group.calls[0].method, "POST");
  assert.equal(group.calls[0].body, BODY);
  assert.equal(group.calls[0].headers[RELEASE_ANNOUNCE_KEY_HEADER], undefined, "the key stays at the edge");
});

test("unset or short key, or a foreign host, is 404 and never reaches the group Worker", async () => {
  for (const over of [{ RELEASE_ANNOUNCE_KEY: undefined }, { RELEASE_ANNOUNCE_KEY: "short" }]) {
    const group = jobs();
    assert.equal((await handleReleaseAnnounce(post(), env({ ...over, GROUP_JOBS: group }))).status, 404);
    assert.equal(group.calls.length, 0);
  }
  const group = jobs();
  assert.equal((await handleReleaseAnnounce(post({}, BODY, "evil.example"), env({ GROUP_JOBS: group }))).status, 404);
  assert.equal(group.calls.length, 0);
});

test("wrong key 403, GET 405, oversized 413, unbound 503; none is forwarded", async () => {
  const group = jobs();
  const e = env({ GROUP_JOBS: group });
  assert.equal((await handleReleaseAnnounce(post({ [RELEASE_ANNOUNCE_KEY_HEADER]: "x".repeat(40) }), e)).status, 403);
  assert.equal((await handleReleaseAnnounce(post({ [RELEASE_ANNOUNCE_KEY_HEADER]: "" }), e)).status, 403);
  assert.equal((await handleReleaseAnnounce(new Request(`https://${HOST}${RELEASE_ANNOUNCE_PATH}`, { headers: { [RELEASE_ANNOUNCE_KEY_HEADER]: KEY } }), e)).status, 405);
  assert.equal((await handleReleaseAnnounce(post({}, "x".repeat(5000)), e)).status, 413);
  assert.equal(group.calls.length, 0);
  assert.equal((await handleReleaseAnnounce(post(), env({ GROUP_JOBS: undefined }))).status, 503);
});

test("no usable answer is 502, so the bot asks again; a bad request stays 400", async () => {
  for (const group of [jobs("not json"), jobs({ status: "maybe" }), jobs({ error: "x" }, 500)]) {
    assert.equal((await handleReleaseAnnounce(post(), env({ GROUP_JOBS: group }))).status, 502);
  }
  const thrown = { fetch: async () => { throw new Error("binding down"); } };
  assert.equal((await handleReleaseAnnounce(post(), env({ GROUP_JOBS: thrown }))).status, 502);
  assert.equal((await handleReleaseAnnounce(post(), env({ GROUP_JOBS: jobs({ error: "bad_request" }, 400) }))).status, 400);
});

test("the Worker routes the path to this handler and never proxies it to the origin", async () => {
  let origin = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { origin++; return new Response("origin"); };
  try {
    const group = jobs({ status: "failed", reason: "not_connected" });
    const res = await worker.fetch(post(), env({ GROUP_JOBS: group }), { waitUntil() {} });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "failed", reason: "not_connected" });
    assert.equal((await worker.fetch(post(), env({ RELEASE_ANNOUNCE_KEY: undefined }), { waitUntil() {} })).status, 404);
    assert.equal(origin, 0);
  } finally { globalThis.fetch = realFetch; }
});

test("the shared answer parser keeps a status and a reason code only", () => {
  assert.deepEqual(releaseAnswer({ status: "unknown", reason: "ambiguous_ack", extra: 1 }), { status: "unknown", reason: "ambiguous_ack" });
  assert.deepEqual(releaseAnswer({ status: "held", reason: "Not A Code" }), { status: "held" });
  assert.equal(releaseAnswer({ status: "unreachable" }), undefined);
  assert.equal(releaseAnswer(null), undefined);
});
