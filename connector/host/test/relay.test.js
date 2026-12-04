import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { healthHttpStatus, startRelay, loadConfig } from "../index.js";
import { CODES, parseConnectorFrame } from "../../lib/protocol.js";

const KEY = "k".repeat(43), TOKEN = "napcat-token";
const quiet = { log() {}, warn() {}, error() {} };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return; await wait(10); }
  throw new Error("timed out waiting");
}
const freePort = () => new Promise((resolve) => { const s = new WebSocketServer({ port: 0, host: "127.0.0.1" }, () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

/** A stand-in for the routing DO speaking the real frames; `autoAck: false` holds acks back. */
async function fakeRouter() {
  const r = { frames: [], sockets: [], autoAck: true, auth: [] };
  r.server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  r.server.on("connection", (ws, req) => {
    r.auth.push(req.headers.authorization);
    r.sockets.push(ws);
    ws.on("message", (data) => {
      const text = String(data);
      if (text === '{"type":"ping"}') { ws.send('{"type":"pong"}'); return; }
      const f = parseConnectorFrame(text);
      assert.ok(f, `well-formed frame: ${text.slice(0, 80)}`);
      r.frames.push(f);
      if (f.type === "hello") ws.send(JSON.stringify({ type: "welcome", version: 1, mode: "cloud" }));
      if (f.type === "event" && r.autoAck) ws.send(JSON.stringify({ type: "ack", upTo: f.seq }));
    });
  });
  await new Promise((resolve) => r.server.on("listening", resolve));
  r.url = `ws://127.0.0.1:${r.server.address().port}/connect`;
  r.of = (type) => r.frames.filter((f) => f.type === type);
  r.live = () => r.sockets.filter((s) => s.readyState === WebSocket.OPEN).at(-1);
  r.action = (frame) => r.live().send(JSON.stringify({ type: "action", timeoutMs: 15000, params: {}, ...frame }));
  return r;
}

/** NapCat: a reverse-WS client that answers actions as told. */
async function fakeNapcat(port, token = TOKEN) {
  const n = { actions: [], answer: (a) => ({ status: "ok", retcode: 0, data: { ok: a.action } }) };
  n.ws = new WebSocket(`ws://127.0.0.1:${port}/`, { headers: { authorization: `Bearer ${token}` } });
  n.ws.on("message", (data) => {
    const a = JSON.parse(String(data));
    n.actions.push(a);
    const reply = n.answer(a);
    if (reply) n.ws.send(JSON.stringify({ ...reply, echo: a.echo }));
  });
  n.closed = new Promise((resolve) => n.ws.on("close", (code) => resolve(code)));
  await new Promise((resolve, reject) => { n.ws.on("open", resolve); n.ws.on("error", reject); });
  n.event = (ev) => n.ws.send(JSON.stringify(ev));
  return n;
}

async function setup(t, over = {}, log = quiet) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "connector-relay-"));
  const router = await fakeRouter();
  const config = { env: "production", url: router.url, key: KEY, napcatToken: TOKEN, listenPort: await freePort(), healthPort: await freePort(), ...over };
  const relay = await startRelay(config, dir, log);
  t.after(async () => { await relay.stop(); for (const s of router.sockets) s.terminate(); await new Promise((r) => router.server.close(r)); });
  await until(() => router.of("hello").length === 1);
  return { dir, router, relay, config };
}
const msg = (id, over = {}) => ({ post_type: "message", message_type: "group", self_id: 10001, group_id: 20002, user_id: 30003, message_id: id, message: [], ...over });

test("relay: config is checked before anything starts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "connector-config-"));
  const write = (c) => fs.writeFileSync(path.join(dir, "connector.json"), JSON.stringify(c), { mode: 0o600 });
  const good = { env: "staging", url: "wss://qqbot-connector.example.workers.dev/connect", key: KEY, napcatToken: TOKEN, listenPort: 3201, healthPort: 3202, groups: [1] };
  write(good);
  assert.equal(loadConfig(dir).env, "staging");
  if (process.platform !== "win32") {
    fs.chmodSync(path.join(dir, "connector.json"), 0o644);
    assert.throws(() => loadConfig(dir), /private/);
    fs.chmodSync(path.join(dir, "connector.json"), 0o600);
  }
  for (const bad of [{ env: "prod" }, { url: "https://x/connect" }, { url: "wss://x/elsewhere" }, { key: "short" }, { napcatToken: "" }, { healthPort: 3201 }, { groups: undefined }]) {
    write({ ...good, ...bad });
    assert.throws(() => loadConfig(dir), /connector\.json/, JSON.stringify(bad));
  }
});

test("relay: hello first; NapCat events go up in order with the key, heartbeats stay local, acknowledged events leave the buffer", async (t) => {
  const { router, relay, config } = await setup(t);
  assert.equal(router.auth[0], `Bearer ${KEY}`);
  assert.deepEqual({ ...router.of("hello")[0], connectorId: "-" }, { type: "hello", version: 1, env: "production", connectorId: "-", selfId: null, napcat: false });
  const napcat = await fakeNapcat(config.listenPort);
  await until(() => router.of("napcat").length === 1);
  assert.equal(router.of("napcat")[0].connected, true);
  napcat.event({ post_type: "meta_event", meta_event_type: "heartbeat", interval: 30000, self_id: 10001 });
  for (let i = 1; i <= 3; i++) napcat.event(msg(i));
  await until(() => router.of("event").length === 3);
  assert.deepEqual(router.of("event").map((f) => [f.seq, f.event.message_id]), [[1, 1], [2, 2], [3, 3]]);
  await until(() => relay.journal.size === 0);
  assert.equal(relay.napcat.selfId, 10001, "learnt from the heartbeat, which itself is not forwarded");
  const healthUrl = `http://127.0.0.1:${config.healthPort}/health`;
  const health = await (await fetch(healthUrl)).json();
  assert.equal(health.mode, "cloud");
  assert.equal(health.napcat, true);
  assert.equal(health.napcatLoggedIn, true);
  assert.equal(health.buffered, 0);
  napcat.event({ post_type: "meta_event", meta_event_type: "heartbeat", interval: 30000, status: { online: false } });
  await until(() => relay.napcat.loggedIn === false);
  const offlineHealth = await (await fetch(healthUrl)).json();
  assert.equal(offlineHealth.napcat, true);
  assert.equal(offlineHealth.napcatLoggedIn, false);
  assert.equal((await fetch(`http://127.0.0.1:${config.healthPort}/other`)).status, 404);
  assert.equal((await fetch(healthUrl, { method: "POST" })).status, 404);
});

test("relay: a wrong NapCat token or a browser is refused", async (t) => {
  const { config } = await setup(t);
  const wrong = await fakeNapcat(config.listenPort, "nope");
  assert.equal(await wrong.closed, 4001);
  const browser = new WebSocket(`ws://127.0.0.1:${config.listenPort}/`, { headers: { authorization: `Bearer ${TOKEN}`, origin: "https://evil.example" } });
  assert.equal(await new Promise((r) => browser.on("close", r)), 4001);
});

test("relay: events not acknowledged before a disconnect are sent again after reconnecting, same sequence", async (t) => {
  const { router, relay, config } = await setup(t);
  const napcat = await fakeNapcat(config.listenPort);
  router.autoAck = false;
  napcat.event(msg(1));
  napcat.event(msg(2));
  await until(() => router.of("event").length === 2);
  router.live().send(JSON.stringify({ type: "ack", upTo: 1 }));
  await until(() => relay.journal.size === 1);
  router.autoAck = true;
  router.live().terminate();
  await until(() => router.of("hello").length === 2, 5000);
  await until(() => router.of("event").length === 3);
  assert.deepEqual(router.of("event").map((f) => f.seq), [1, 2, 2], "only the unacknowledged one again");
  await until(() => relay.journal.size === 0);
});

test("relay: cloud mode refuses unpermitted sends before NapCat sees them; reads run and return the protocol's codes", async (t) => {
  const { router, config } = await setup(t);
  const napcat = await fakeNapcat(config.listenPort);
  await until(() => router.of("napcat").length === 1);
  router.action({ id: "s1", action: "send_group_msg", params: { group_id: 1, message: "x" }, kind: "read" });
  router.action({ id: "r1", action: "get_group_member_info", params: { group_id: 1, user_id: 2 } });
  await until(() => router.of("result").length === 2);
  const byId = Object.fromEntries(router.of("result").map((f) => [f.id, f]));
  assert.deepEqual({ code: byId.s1.code, error: byId.s1.error }, { code: CODES.REFUSED, error: "not_allowed" }, "the caller's label 'read' is not trusted");
  assert.deepEqual({ code: byId.r1.code, data: byId.r1.data }, { code: CODES.OK, data: { ok: "get_group_member_info" } });
  assert.deepEqual(napcat.actions.map((a) => a.action), ["get_group_member_info"], "NapCat never saw the send");

  napcat.answer = () => ({ status: "failed", retcode: 100, data: null });
  router.action({ id: "r2", action: "get_msg", params: { message_id: 1 } });
  await until(() => router.of("result").length === 3);
  assert.equal(router.of("result")[2].code, CODES.REJECTED);

  // No answer in time: TIMEOUT; the answer that comes later is passed on as evidence only.
  let held;
  napcat.answer = (a) => { held = a; return null; };
  router.action({ id: "r3", action: "get_msg", params: { message_id: 2 }, timeoutMs: 100 });
  await until(() => router.of("result").length === 4);
  assert.equal(router.of("result")[3].code, CODES.TIMEOUT);
  napcat.ws.send(JSON.stringify({ status: "ok", retcode: 0, data: {}, echo: held.echo }));
  await until(() => router.of("late-result").length === 1);
  assert.deepEqual({ id: router.of("late-result")[0].id, code: router.of("late-result")[0].code }, { id: "r3", code: CODES.OK });

  // NapCat gone: reported, and actions are provably not sent.
  napcat.ws.close();
  await until(() => router.of("napcat").length === 2);
  assert.equal(router.of("napcat")[1].connected, false);
  router.action({ id: "r4", action: "get_msg", params: {} });
  await until(() => router.of("result").length === 5);
  assert.equal(router.of("result")[4].code, CODES.NOT_CONNECTED);
});

test("relay: an action in flight when NapCat drops is reported as unknown", async (t) => {
  const { router, config } = await setup(t);
  const napcat = await fakeNapcat(config.listenPort);
  napcat.answer = () => null;
  await until(() => router.of("napcat").length === 1);
  router.action({ id: "r1", action: "get_msg", params: {} });
  await until(() => napcat.actions.length === 1);
  napcat.ws.terminate();
  await until(() => router.of("result").length === 1);
  assert.equal(router.of("result")[0].code, CODES.CONNECTION_CLOSED);
});

test("relay: staging also keeps staging's own rules for reads; private senders are remembered from events", async (t) => {
  const { router, relay, config } = await setup(t, { env: "staging", groups: [20002] });
  assert.equal(router.of("hello")[0].env, "staging");
  const napcat = await fakeNapcat(config.listenPort);
  napcat.event(msg(1));
  napcat.event(msg(2, { message_type: "private", group_id: undefined, user_id: 55555 }));
  await until(() => router.of("event").length === 2);
  assert.equal(relay.recent.recent(55555), true, "a private sender is remembered for staging's reply window");
  assert.equal(relay.recent.recent(30003), false, "a group message does not open the private window");
  router.action({ id: "s1", action: "send_private_msg", params: { user_id: 55555, message: "x" } });
  await until(() => router.of("result").length === 1);
  assert.equal(router.of("result")[0].error, "not_allowed", "cloud allowlist comes first, even for a recent sender");
  assert.equal(napcat.actions.length, 0);
});

test("relay: main.js starts when loaded the way pm2 loads it (through another module), and a bad config exits with the reason", async (t) => {
  const { spawn } = await import("node:child_process");
  const main = new URL("../main.js", import.meta.url).href;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "connector-main-"));
  const healthPort = await freePort();
  // The config only accepts wss://, so the upstream never connects here: this checks that the process starts.
  fs.writeFileSync(path.join(dir, "connector.json"), JSON.stringify({ env: "production", url: "wss://qqbot-connector.example.workers.dev/connect", key: KEY, napcatToken: TOKEN, listenPort: await freePort(), healthPort }), { mode: 0o600 });
  // Like pm2's container: process.argv[1] is not main.js; the script is imported.
  const child = spawn(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(main)})`], { env: { ...process.env, QQBOT_CONFIG_DIR: dir }, stdio: "pipe" });
  t.after(() => child.kill());
  let health;
  const end = Date.now() + 8000;
  while (Date.now() < end && !health) { health = await fetch(`http://127.0.0.1:${healthPort}/health`).then((r) => r.json()).catch(() => undefined); if (!health) await wait(100); }
  assert.equal(health?.mode, "cloud", "the relay is up and serving /health");

  const bad = fs.mkdtempSync(path.join(os.tmpdir(), "connector-main-bad-"));
  fs.writeFileSync(path.join(bad, "connector.json"), JSON.stringify({ env: "nope" }), { mode: 0o600 });
  const failing = spawn(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(main)})`], { env: { ...process.env, QQBOT_CONFIG_DIR: bad }, stdio: "pipe" });
  let stderr = "";
  failing.stderr.on("data", (d) => { stderr += d; });
  const code = await new Promise((r) => failing.on("exit", r));
  assert.equal(code, 1);
  assert.match(stderr, /not started: connector\.json: env must be production or staging/);
});

// #964: see_image cannot work without mediaUploadUrl, so the relay says so when it starts, and /health shows the media side.
test("relay: without mediaUploadUrl it warns at start; /health shows whether media is configured and its latest upload", async (t) => {
  const lines = [];
  const off = await setup(t, {}, { log() {}, warn: (line) => lines.push(line), error() {} });
  assert.equal(lines.filter((line) => line.includes("mediaUploadUrl")).length, 1);
  assert.deepEqual((await (await fetch(`http://127.0.0.1:${off.config.healthPort}/health`)).json()).media, { configured: false });
  lines.length = 0;
  const on = await setup(t, { mediaUploadUrl: "https://connector.example/media" }, { log() {}, warn: (line) => lines.push(line), error() {} });
  assert.deepEqual(lines, []);
  assert.deepEqual((await (await fetch(`http://127.0.0.1:${on.config.healthPort}/health`)).json()).media,
    { configured: true, cacheRoot: false, lastUploadAt: null, lastFailureAt: null, lastFailure: null });
});

test("relay: /health lists idle cache reads and stays 200 until one is stuck", async (t) => {
  const on = await setup(t, { mediaUploadUrl: "https://connector.example/media", mediaCacheRoot: "/tmp" });
  const res = await fetch(`http://127.0.0.1:${on.config.healthPort}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.media.cache, { inFlight: 0, oldestMs: 0, timedOut: 0, unreaped: 0, bypassed: false, unhealthy: false });
  assert.equal(healthHttpStatus({ cache: { unhealthy: true } }), 503);
});
