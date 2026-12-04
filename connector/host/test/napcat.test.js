import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { WebSocket } from "ws";
import { NAPCAT_TEXT, NapCatSide } from "../napcat.js";
import { CODES, LIMITS } from "../../lib/protocol.js";

const TOKEN = "napcat-token";
const quiet = { log() {}, warn() {}, error() {} };

/** A socket that records the handlers NapCatSide registers, without opening a port. */
function fakeSocket() {
  const ws = new EventEmitter();
  ws.readyState = WebSocket.OPEN;
  ws.sent = [];
  ws.terminated = false;
  ws.closed = null;
  ws.send = (m) => { ws.sent.push(JSON.parse(m)); };
  ws.close = (code, reason) => { ws.closed = { code, reason }; ws.emit("close"); };
  ws.terminate = () => { ws.terminated = true; ws.readyState = WebSocket.CLOSED; ws.emit("close"); };
  ws.ping = () => {};
  return ws;
}
const authed = (over = {}) => ({ url: "/", headers: { authorization: `Bearer ${TOKEN}` }, ...over });

test("napcat: token, browser origin, and a missing token are refused before any event is accepted", () => {
  const side = new NapCatSide({ port: 0, token: TOKEN, log: quiet });
  const browser = fakeSocket();
  side.accept(browser, authed({ headers: { authorization: `Bearer ${TOKEN}`, origin: "https://evil.example" } }));
  assert.deepEqual(browser.closed, { code: 4001, reason: "unauthorized" });
  const wrong = fakeSocket();
  side.accept(wrong, { url: "/", headers: { authorization: "Bearer nope" } });
  assert.equal(wrong.closed.code, 4001);
  const query = fakeSocket();
  side.accept(query, { url: `/?access_token=${TOKEN}`, headers: {} });
  assert.equal(query.closed, null, "the access_token query matches the header");
  assert.equal(side.connected, true);
  const bare = new NapCatSide({ port: 0, token: "", log: quiet });
  const open = fakeSocket();
  bare.accept(open, { url: "/", headers: {} });
  assert.equal(open.closed.code, 4001);
});

test("napcat: a replaced connection's events are ignored; meta events stay local; silence drops the socket", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const clock = { now: 1_000_000 };
  const side = new NapCatSide({ port: 0, token: TOKEN, now: () => clock.now, log: quiet });
  const events = [];
  side.on("event", (ev) => events.push(ev));
  const first = fakeSocket();
  const second = fakeSocket();
  side.accept(first, authed());
  side.accept(second, authed());
  first.emit("message", JSON.stringify({ post_type: "message", message_type: "group", message_id: 1, self_id: 9 }));
  second.emit("message", JSON.stringify({ post_type: "meta_event", meta_event_type: "lifecycle", self_id: 9 }));
  second.emit("message", JSON.stringify({ post_type: "meta_event", meta_event_type: "heartbeat", interval: 60_000, self_id: 9 }));
  second.emit("message", JSON.stringify({ post_type: "message", message_type: "group", message_id: 2, self_id: 9 }));
  assert.deepEqual(events.map((e) => e.message_id), [2]);
  assert.equal(side.selfId, 9);

  clock.now += LIMITS.staleMs + 1;
  t.mock.timers.tick(LIMITS.pingMs);
  assert.equal(second.terminated, false, "a heartbeat interval of 60s keeps the socket for 180s");
  second.emit("pong");
  clock.now += 180_001;
  t.mock.timers.tick(LIMITS.pingMs);
  assert.equal(second.terminated, true);
});

test("napcat: a send that throws was not delivered; a late result past the window is dropped", async () => {
  const clock = { now: 5_000 };
  const side = new NapCatSide({ port: 0, token: TOKEN, now: () => clock.now, log: quiet });
  const ws = fakeSocket();
  ws.send = () => { throw new Error("boom"); };
  side.active = ws;
  assert.deepEqual(await side.call("id", "get_msg", {}, 1000), { code: CODES.NOT_CONNECTED });
  assert.equal(side.pending.size, 0);

  const live = fakeSocket();
  side.active = live;
  let pending;
  live.send = (m) => { pending = JSON.parse(m); };
  const result = side.call("later", "get_msg", {}, 20);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal((await result).code, CODES.TIMEOUT);
  clock.now += LIMITS.lateResultMs + 1;
  const late = [];
  side.on("late", (r) => late.push(r));
  side.response({ echo: pending.echo, status: "ok", retcode: 0, data: {} });
  assert.deepEqual(late, [], "past the evidence window the result is not forwarded");
  assert.equal(side.late.size, 0);
});

test("napcat: dropping the socket reports in-flight calls as unknown", async () => {
  const side = new NapCatSide({ port: 0, token: TOKEN, now: () => 1, log: quiet });
  const ws = fakeSocket();
  const gone = [];
  side.on("disconnected", () => gone.push(true));
  side.accept(ws, authed());
  ws.send = () => {};
  const pending = side.call("id", "get_msg", {}, 5_000);
  ws.emit("close");
  assert.deepEqual(await pending, { code: CODES.CONNECTION_CLOSED });
  assert.deepEqual(gone, [true]);
});

// #978: NapCat's error text can name a path or a link. It stays on a symbol key, so the router frame never carries it.
test("napcat: a failed result keeps NapCat's error text off the JSON frame", async () => {
  const side = new NapCatSide({ port: 0, token: TOKEN, log: quiet });
  const ws = fakeSocket();
  side.active = ws;
  const failed = side.call("f", "upload_group_file", {}, 1000);
  side.response({ echo: ws.sent[0].echo, status: "failed", retcode: 1200, message: "识别URL失败, uri= /private/x", wording: "w", data: null });
  const result = await failed;
  assert.equal(result[NAPCAT_TEXT], "识别URL失败, uri= /private/x");
  assert.deepEqual(JSON.parse(JSON.stringify({ type: "result", id: "f", ...result })), { type: "result", id: "f", code: CODES.REJECTED, status: "failed", retcode: 1200, data: null });
  const ok = side.call("o", "get_msg", {}, 1000);
  side.response({ echo: ws.sent[1].echo, status: "ok", retcode: 0, message: "", data: {} });
  assert.equal((await ok)[NAPCAT_TEXT], undefined);
});

test("napcat (#1740): loggedIn tracks heartbeat meta_event status.online and resets on close/reconnect", () => {
  const side = new NapCatSide({ port: 0, token: TOKEN, log: quiet });
  assert.equal(side.online, true);
  assert.equal(side.loggedIn, false);

  const first = fakeSocket();
  side.accept(first, authed());
  assert.equal(side.connected, true);
  assert.equal(side.loggedIn, true);

  first.emit("message", JSON.stringify({ post_type: "meta_event", meta_event_type: "heartbeat", interval: 30_000, status: { online: false, good: true } }));
  assert.equal(side.connected, true);
  assert.equal(side.online, false);
  assert.equal(side.loggedIn, false);

  // Non-boolean status.online does not override current state.
  first.emit("message", JSON.stringify({ post_type: "meta_event", meta_event_type: "heartbeat", status: { online: "yes" } }));
  assert.equal(side.loggedIn, false);

  first.emit("message", JSON.stringify({ post_type: "meta_event", meta_event_type: "heartbeat", status: { online: true } }));
  assert.equal(side.loggedIn, true);

  // Drop back to offline, then close: online resets to true while connected/loggedIn become false.
  first.emit("message", JSON.stringify({ post_type: "meta_event", meta_event_type: "heartbeat", status: { online: false } }));
  assert.equal(side.loggedIn, false);
  first.emit("close");
  assert.equal(side.connected, false);
  assert.equal(side.online, true);
  assert.equal(side.loggedIn, false);

  // Reconnecting with a fresh socket starts loggedIn=true; stale replaced socket heartbeats are ignored.
  const second = fakeSocket();
  side.accept(second, authed());
  second.emit("message", JSON.stringify({ post_type: "meta_event", meta_event_type: "heartbeat", status: { online: false } }));
  assert.equal(side.loggedIn, false);
  const third = fakeSocket();
  side.accept(third, authed());
  assert.equal(side.online, true);
  assert.equal(side.loggedIn, true);
  second.emit("message", JSON.stringify({ post_type: "meta_event", meta_event_type: "heartbeat", status: { online: false } }));
  assert.equal(side.loggedIn, true);
});
