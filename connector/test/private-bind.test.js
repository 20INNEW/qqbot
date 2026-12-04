// #852: the routing DO takes only binding codes and the following 确认 by private message; every other private
// message is dropped. The only private send is the one binding reply, checked again by the host relay.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Router } from "../worker/index.js";
import { CODES, PROTOCOL_VERSION } from "../lib/protocol.js";
import { BindReplies, RecentBinders, bindReplyAllowed, bindReplyParams, bindingState, handlePrivateBind, routerMemberLookup } from "../lib/private-bind.js";
import { refusal } from "../host/policy.js";
import { BIND_REPLIES, bindPrompt, cloudBindingEnabled, isBindReply, parseBindMessage } from "../../src/accounts/bind-code.js";

const SECRET = "s".repeat(43);
const QQ = 30003, OTHER = 40004, PUBLIC = 20002;
const PROMPT = bindPrompt("r***@example.org");

function fakeSql() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...bindings) {
      if (!bindings.length && query.includes(";")) { db.exec(query); return { toArray: () => [], rowsWritten: 0 }; }
      const stmt = db.prepare(query);
      if (/^\s*select/i.test(query)) { const rows = stmt.all(...bindings).map((r) => ({ ...r })); return { toArray: () => rows, rowsWritten: 0 }; }
      const { changes } = stmt.run(...bindings);
      return { toArray: () => [], rowsWritten: Number(changes) };
    },
  };
}
function fakeSocket() {
  let att = null;
  return {
    sent: [], closed: null,
    send(m) { this.sent.push(JSON.parse(m)); },
    close(code, reason) { this.closed = { code, reason }; },
    serializeAttachment(v) { att = structuredClone(v); },
    deserializeAttachment() { return att && structuredClone(att); },
    frames(type) { return this.sent.filter((f) => f.type === type); },
  };
}
/** A binder that answers like BindingService for one live code; records what it was asked. */
function fakeBinder({ live = "ABCD2345", reply = PROMPT, fail = false } = {}) {
  const calls = [];
  return {
    calls,
    async intercepts(qqId, text) { calls.push(["intercepts", qqId, text]); if (fail) throw new Error("d1"); const p = parseBindMessage(text); return p?.kind === "bind" ? p.code === live : false; },
    async handleMessage(qqId, text) { calls.push(["handle", qqId, text]); return reply; },
  };
}
const configured = { ENVIRONMENT: "production", CLOUD_BINDING: "on", DB: { prepare() {} }, ACCOUNT_SECRET: SECRET, PUBLIC_GROUPS: String(PUBLIC) };
function router(env, binder = fakeBinder()) {
  const sockets = [], clock = { now: Date.parse("2026-10-18T01:00:00Z") };
  const ctx = { storage: { sql: fakeSql() }, getWebSockets: () => sockets.filter((s) => !s.closed), acceptWebSocket: (s) => sockets.push(s), setWebSocketAutoResponse() {} };
  const made = [];
  const r = new Router(ctx, env, { now: () => clock.now, binder: (e, act) => { made.push(e); return binder; } });
  const ws = fakeSocket();
  ctx.acceptWebSocket(ws);
  const say = (frame) => r.webSocketMessage(ws, JSON.stringify(frame));
  return { r, ws, say, clock, made, binder, hello: () => say({ type: "hello", version: PROTOCOL_VERSION, env: env.ENVIRONMENT, connectorId: "c1", selfId: 10001, napcat: true }) };
}
const dm = (id, text, over = {}) => ({ post_type: "message", message_type: "private", self_id: 10001, user_id: QQ, message_id: id, message: [{ type: "text", data: { text } }], ...over });
const event = (seq, ev, receivedAt) => ({ type: "event", seq, receivedAt, event: ev });
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
/** Answer every action frame with OK, as NapCat would. */
async function answer(c) {
  for (const f of c.ws.frames("action")) if (!f.answered) { f.answered = true; await c.say({ type: "result", id: f.id, code: CODES.OK, data: { message_id: 1 } }); }
}

test("bind code (#852): the shared parser and the reply list are the binding service's", () => {
  assert.deepEqual(parseBindMessage(" 绑定 abcd-2345 "), { kind: "bind", code: "ABCD2345", source: "production" });
  assert.deepEqual(parseBindMessage("S-ABCD-2345"), { kind: "bind", code: "SABCD2345", source: "staging" });
  assert.deepEqual(parseBindMessage("确认"), { kind: "confirm" });
  for (const t of ["ABCDEFGH", "23456789", "今天天气", "确认一下", "ABCD-23450"]) assert.equal(parseBindMessage(t), null, t);
  for (const t of [...Object.values(BIND_REPLIES), PROMPT]) assert.equal(isBindReply(t), true, t);
  for (const t of ["你好", bindPrompt("任意 文本"), bindPrompt("a。b***@x"), `${PROMPT} `, PROMPT.replace("5 分钟", "50 分钟"), null]) assert.equal(isBindReply(t), false, String(t));
});

test("switch (#852, #1742): CLOUD_BINDING defaults on in all environments and turns off only when set to 'off'", () => {
  const { CLOUD_BINDING, ...base } = configured;
  assert.equal(bindingState({ ...base, ENVIRONMENT: "staging" }), "on", "staging default");
  assert.equal(bindingState({ ...base, ENVIRONMENT: "staging", CLOUD_BINDING: "off" }), "off", "staging switched off");
  assert.equal(bindingState({ ...base, ENVIRONMENT: "production" }), "on", "production default");
  assert.equal(bindingState({ ...base, ENVIRONMENT: "production", CLOUD_BINDING: "off" }), "off", "production switched off");
  assert.equal(bindingState({ ...base, ENVIRONMENT: "production", CLOUD_BINDING: "on" }), "on", "production explicit on");
  assert.equal(bindingState({ ENVIRONMENT: "staging" }), "not_configured", "staging default without the secrets: nothing is handled");
  assert.equal(bindingState({ ENVIRONMENT: "production" }), "not_configured", "production default without the secrets");
});

test("router (#852): staging answers a staging code with no CLOUD_BINDING set; CLOUD_BINDING=off drops it", async () => {
  const { CLOUD_BINDING, ...base } = configured;
  for (const [env, sends] of [[{ ...base, ENVIRONMENT: "staging" }, 1], [{ ...base, ENVIRONMENT: "staging", CLOUD_BINDING: "off" }, 0]]) {
    const c = router(env, fakeBinder({ live: "SABCD2345" }));
    await c.hello();
    await c.say(event(1, dm(1, "S-ABCD-2345"), c.clock.now));
    await tick();
    assert.equal(c.ws.frames("action").filter((f) => f.action === "send_private_msg").length, sends, JSON.stringify(env.CLOUD_BINDING));
  }
});

test("router (#852): with CLOUD_BINDING off or not configured, private messages are only counted and acked", async () => {
  for (const env of [{ ENVIRONMENT: "production" }, { ...configured, CLOUD_BINDING: "off" }, { ...configured, DB: undefined }, { ...configured, ACCOUNT_SECRET: "short" }, { ...configured, PUBLIC_GROUPS: "" }]) {
    const c = router(env);
    await c.hello();
    await c.say(event(1, dm(1, "ABCD2345"), c.clock.now));
    await tick();
    assert.deepEqual(c.ws.frames("ack").map((f) => f.upTo), [1]);
    assert.deepEqual(c.ws.frames("action"), [], "nothing sent");
    assert.deepEqual(c.made, [], "no binding service built");
    assert.equal(c.r.stats().binding, bindingState(env));
  }
  assert.equal(bindingState({ ...configured, DB: undefined }), "not_configured");
  assert.equal(bindingState(configured), "on");
});

test("router (#852): a live code gets one reply to the sender, as a temp session in the public group; the ack does not wait", async () => {
  const c = router(configured);
  await c.hello();
  await c.say(event(1, dm(1, "绑定 ABCD-2345"), c.clock.now));
  assert.deepEqual(c.ws.frames("ack").map((f) => f.upTo), [1], "acked before the reply goes out");
  await tick();
  const sends = c.ws.frames("action");
  assert.equal(sends.length, 1);
  assert.equal(sends[0].action, "send_private_msg");
  assert.deepEqual(sends[0].params, { user_id: QQ, group_id: PUBLIC, message: [{ type: "text", data: { text: PROMPT } }] });
  assert.deepEqual(c.binder.calls.map((x) => x[0]), ["intercepts", "handle"]);
  await answer(c);
  await tick();
  const today = c.r.stats().days["2026-10-18"];
  assert.equal(today.bind_waiting, 1);
  assert.equal(today["event:message.private"].n, 1);
  // The same message replayed is a duplicate: the binding service is not asked again.
  await c.say(event(2, dm(1, "绑定 ABCD-2345"), c.clock.now));
  await tick();
  assert.equal(c.binder.calls.length, 2);
  assert.equal(c.ws.frames("action").length, 1);
});

test("router (#852): everything else is dropped with no reply and never reaches a group object", async () => {
  const handed = [];
  const env = { ...configured, CLOUD_GROUPS: String(PUBLIC), GROUP_AGENT: { idFromName: (n) => n, get: () => ({ fetch: async (req) => { handed.push(req.url); return new Response("{}", { status: 202 }); } }) } };
  const c = router(env);
  await c.hello();
  const cases = [
    dm(1, "今天天气怎么样"),
    dm(2, "ABCD2345", { message: [{ type: "text", data: { text: "ABCD2345" } }, { type: "image", data: {} }] }),
    dm(3, "ZZZZ2222"),
    dm(4, "确认"),
    dm(5, "SABCD2345"),
    dm(6, "", { message: [] }),
  ];
  for (const [i, ev] of cases.entries()) await c.say(event(i + 1, ev, c.clock.now));
  await tick();
  assert.deepEqual(c.ws.frames("ack").map((f) => f.upTo), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(c.ws.frames("action"), []);
  assert.deepEqual(handed, []);
  const today = c.r.stats().days["2026-10-18"];
  assert.equal(today.private_dropped, 3, "ordinary text, a code with an image, an empty message");
  assert.equal(today.bind_miss, 2, "a code not live here and 确认 with nothing pending");
  assert.equal(today.bind_foreign, 1, "a staging code seen by production");
  assert.deepEqual(c.binder.calls.map((x) => x[2]), ["ZZZZ2222", "确认"], "the foreign code never reaches the store");
});

test("router (#852): a store failure is counted and answers nothing", async () => {
  const c = router(configured, fakeBinder({ fail: true }));
  await c.hello();
  await c.say(event(1, dm(1, "ABCD2345"), c.clock.now));
  await tick();
  assert.deepEqual(c.ws.frames("action"), []);
  assert.equal(c.r.stats().days["2026-10-18"].bind_failed, 1);
});

test("router (#852): act sends a private message only once, only as the registered reply to that person", async () => {
  const c = router(configured);
  await c.hello();
  const msg = (text) => [{ type: "text", data: { text } }];
  const refused = { code: CODES.REFUSED, error: "not allowed" };
  assert.deepEqual(await c.r.act({ action: "send_private_msg", params: { user_id: QQ, message: msg(PROMPT) } }), refused, "nothing registered");
  assert.equal(c.r.bindReplies.allow(QQ, PUBLIC, PROMPT), true);
  assert.deepEqual(await c.r.act({ action: "send_private_msg", params: { user_id: OTHER, group_id: PUBLIC, message: msg(PROMPT) } }), refused, "someone else");
  assert.deepEqual(await c.r.act({ action: "send_private_msg", params: { user_id: QQ, group_id: PUBLIC, message: msg("别的内容") } }), refused, "other text");
  assert.deepEqual(await c.r.act({ action: "send_private_msg", params: { user_id: QQ, group_id: 99999, message: msg(PROMPT) } }), refused, "other group");
  assert.deepEqual(await c.r.act({ action: "send_private_forward_msg", params: { user_id: QQ, group_id: PUBLIC, messages: [] } }), refused, "other action");
  const ok = c.r.act({ action: "send_private_msg", params: { user_id: QQ, group_id: PUBLIC, message: msg(PROMPT) } });
  await answer(c);
  assert.equal((await ok).code, CODES.OK);
  assert.deepEqual(await c.r.act({ action: "send_private_msg", params: { user_id: QQ, group_id: PUBLIC, message: msg(PROMPT) } }), refused, "used once");
  // Only binding replies can be registered, and a registration expires.
  assert.equal(c.r.bindReplies.allow(QQ, PUBLIC, "随便一句话"), false);
  c.r.bindReplies.allow(QQ, PUBLIC, PROMPT);
  c.clock.now += 61_000;
  assert.deepEqual(await c.r.act({ action: "send_private_msg", params: { user_id: QQ, group_id: PUBLIC, message: msg(PROMPT) } }), refused, "expired");
});

test("private bind (#852): BIND_REPLY=private sends without a group; the event's own public group wins", () => {
  const groups = [PUBLIC, 50005];
  assert.deepEqual(bindReplyParams(dm(1, "x"), "t", groups, "private"), { user_id: QQ, message: [{ type: "text", data: { text: "t" } }] });
  assert.equal(bindReplyParams(dm(1, "x", { sender: { group_id: 50005 } }), "t", groups).group_id, 50005);
  assert.equal(bindReplyParams(dm(1, "x", { group_id: 77777 }), "t", groups).group_id, PUBLIC, "not a public group: the first one");
});

test("private bind (#852): membership goes through get_group_member_info; only a definite answer counts", async () => {
  const answers = { OK: { code: "OK", data: { user_id: QQ } }, REJECTED: { code: "REJECTED" }, TIMEOUT: { code: "TIMEOUT" } };
  const asked = [];
  for (const [code, expect] of [["OK", true], ["REJECTED", false], ["TIMEOUT", "throws"]]) {
    const check = routerMemberLookup(async (req) => { asked.push(req); return answers[code]; });
    if (expect === "throws") await assert.rejects(check(PUBLIC, QQ));
    else assert.equal(await check(PUBLIC, QQ), expect);
  }
  assert.deepEqual(asked[0], { action: "get_group_member_info", params: { group_id: PUBLIC, user_id: QQ, no_cache: true }, timeoutMs: 10_000 });
  // A different user in the answer is not this member.
  assert.equal(await routerMemberLookup(async () => ({ code: "OK", data: { user_id: OTHER } }))(PUBLIC, QQ), false);
});

test("private bind (#852): handlePrivateBind sends only what the binding service answers", async () => {
  const sent = [], counts = [];
  const run = (text, binder, environment = "production") => handlePrivateBind({ event: dm(1, text), environment, binder, send: async (t) => sent.push(t), count: (k) => counts.push(k) });
  await run("SABCD2345", fakeBinder({ live: "SABCD2345" }), "staging");
  await run("确认", { intercepts: async () => true, handleMessage: async () => null });
  assert.deepEqual(sent, [PROMPT]);
  assert.deepEqual(counts, ["bind_miss"]);
});

test("host relay (#852): lets through only a binding reply to someone who just sent a code", () => {
  const binders = new RecentBinders();
  const now = Date.parse("2026-10-18T01:00:00Z");
  binders.note(dm(1, "今天天气"), now);
  binders.note({ ...dm(2, "ABCD2345"), user_id: OTHER, message_type: "group" }, now);
  const reply = (over = {}) => ({ user_id: QQ, group_id: PUBLIC, message: [{ type: "text", data: { text: PROMPT } }], ...over });
  const groups = [PUBLIC];
  const opts = { env: "production", cloudGroups: new Set(), binders, botGroups: groups, now };
  assert.equal(refusal("send_private_msg", reply(), opts), "not_allowed", "no code seen from this person");
  binders.note(dm(3, "ABCD-2345"), now);
  assert.equal(bindReplyAllowed("send_private_msg", reply(), binders, groups, now), true);
  assert.equal(refusal("send_private_msg", reply(), opts), undefined);
  assert.equal(refusal("send_private_msg", reply(), { ...opts, binders: undefined }), "not_allowed", "cloudBinding off: no binders");
  for (const [why, params] of [
    ["other text", reply({ message: [{ type: "text", data: { text: "你好" } }] })],
    ["two segments", reply({ message: [{ type: "text", data: { text: PROMPT } }, { type: "text", data: { text: "" } }] })],
    ["other person", reply({ user_id: OTHER })],
    ["group not in the bot config", reply({ group_id: 99999 })],
    ["extra field", reply({ auto_escape: true })],
  ]) assert.equal(refusal("send_private_msg", params, opts), "not_allowed", why);
  assert.equal(refusal("send_private_forward_msg", { user_id: QQ, messages: [] }, opts), "not_allowed");
  assert.equal(refusal("send_private_msg", reply(), { ...opts, now: now + 10 * 60_000 }), "not_allowed", "the window is 10 minutes");
  // Staging's own rules still apply on top: the temp-session group must be one of staging's groups.
  const recent = { recent: () => true };
  assert.equal(refusal("send_private_msg", reply(), { ...opts, env: "staging", groups: [55555], recent }), "group_not_configured");
  assert.equal(refusal("send_private_msg", reply(), { ...opts, env: "staging", groups: [PUBLIC], recent }), undefined);
});

test("bind replies (#852): the registry holds at most one reply per person", () => {
  let now = 0;
  const b = new BindReplies(() => now);
  b.allow(QQ, undefined, BIND_REPLIES.bound);
  b.allow(QQ, undefined, BIND_REPLIES.expired);
  const params = (text) => ({ user_id: QQ, message: [{ type: "text", data: { text } }] });
  assert.equal(b.take("send_private_msg", params(BIND_REPLIES.bound)), false, "replaced by the later reply");
  assert.equal(b.take("send_private_msg", params(BIND_REPLIES.expired)), true);
  now = 1;
  assert.equal(b.allow("12", undefined, BIND_REPLIES.bound), false, "not a QQ id");
});
