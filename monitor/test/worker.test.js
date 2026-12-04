import test from "node:test";
import assert from "node:assert/strict";
import worker, { Monitor } from "../worker/index.js";
import { parseHeartbeat } from "../lib/heartbeat.js";
import { notify } from "../lib/notify.js";

const KEY = "k".repeat(43);
const MIN = 60_000;
const beat = (over = {}) => ({ v: 1, environment: "production", connected: true, pending: 0, overdueTasks: 0, degraded: [], unhandledRejections: 0, uptimeSec: 60, commit: "abc1234", ...over });

function fakeStorage() {
  const data = new Map();
  let alarm = null;
  return {
    data,
    get alarm() { return alarm; },
    get: async (k) => structuredClone(data.get(k)),
    put: async (k, v) => { data.set(k, structuredClone(v)); },
    getAlarm: async () => alarm,
    setAlarm: async (t) => { alarm = t; },
    fire() { alarm = null; },
  };
}
function telegram() {
  const sent = [];
  return { sent, fetch: async (url, init) => { sent.push({ url, body: JSON.parse(init.body), headers: init.headers, redirect: init.redirect, signal: init.signal }); return new Response("{}", { status: 200 }); } };
}
/** A namespace whose single instance is a real Monitor with fake storage and clock. */
function env(over = {}) {
  const storage = fakeStorage(), tg = telegram(), clock = { now: 0 };
  const e = { HEARTBEAT_KEY: KEY, TELEGRAM_BOT_TOKEN: "bot-token", TELEGRAM_CHAT_ID: "42", LABEL: "生产", ...over };
  const instance = new Monitor({ storage }, e, { now: () => clock.now, fetch: tg.fetch });
  e.MONITOR = { idFromName: (n) => n, get: () => ({ fetch: (url, init) => instance.fetch(new Request(url, init)) }) };
  return { e, storage, tg, clock, instance };
}
const post = (body, key = KEY) => new Request("https://monitor.example/heartbeat", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });

test("worker (#319): fails closed and only answers its own routes, with the right key", async () => {
  const { e } = env();
  assert.equal((await worker.fetch(post(beat()), { ...e, HEARTBEAT_KEY: "" })).status, 503);
  assert.equal((await worker.fetch(post(beat(), "wrong"), e)).status, 401);
  assert.equal((await worker.fetch(new Request("https://monitor.example/heartbeat", { method: "POST", body: "{}" }), e)).status, 401);
  for (const [method, path] of [["GET", "/"], ["GET", "/heartbeat"], ["GET", "/test-alert"], ["POST", "/status"], ["PUT", "/heartbeat"]])
    assert.equal((await worker.fetch(new Request(`https://monitor.example${path}`, { method, headers: { authorization: `Bearer ${KEY}` } }), e)).status, 404, `${method} ${path}`);
  assert.equal((await worker.fetch(post(beat()), e)).status, 204);
});

test("worker (#319): a malformed or oversize heartbeat is refused and stores nothing", async () => {
  const { e, storage } = env();
  for (const body of ["not json", "[]", { ...beat(), v: 2 }, { ...beat(), connected: "yes" }, { ...beat(), pending: -1 }, { ...beat(), degraded: ["a b"] }, { ...beat(), environment: "dev" }, { ...beat(), commit: "main" }, JSON.stringify({ ...beat(), pad: "x".repeat(5000) })])
    assert.equal((await worker.fetch(post(body), e)).status, 400, String(typeof body === "string" ? body.slice(0, 20) : JSON.stringify(body)));
  assert.equal(storage.data.size, 0);
});

test("heartbeat (#319): only whitelisted fields are kept", () => {
  const parsed = parseHeartbeat({ ...beat(), groups: [123456], messages: ["hi"], antiRepeat: { roles: { 1: "admin" } } });
  assert.deepEqual(parsed, beat());
});

test("monitor (#319): the alarm keeps checking after beats stop, alerts once to Telegram and recovers on the next beat", async () => {
  const { e, storage, tg, clock } = env({ ALERT_TELEGRAM: "on" });
  for (let m = 0; m <= 2; m++) { clock.now = m * MIN; assert.equal((await worker.fetch(post(beat()), e)).status, 204); }
  assert.equal(storage.alarm, MIN, "the first beat schedules the periodic check");
  // A fresh instance per alarm, as after an eviction: everything it needs is in storage.
  for (let m = 3; m <= 10; m++) { clock.now = m * MIN; storage.fire(); await new Monitor({ storage }, e, { now: () => clock.now, fetch: tg.fetch }).alarm(); }
  assert.equal(storage.alarm, 11 * MIN, "each alarm schedules the next");
  assert.equal(tg.sent.length, 1);
  assert.match(tg.sent[0].url, /^https:\/\/api\.telegram\.org\/botbot-token\/sendMessage$/);
  assert.equal(tg.sent[0].body.chat_id, "42");
  assert.match(tg.sent[0].body.text, /^\[qqbot 生产\] Mac mini 转发程序 \d+ 分钟没有心跳/);
  clock.now = 11 * MIN;
  await worker.fetch(post(beat()), e);
  assert.equal(tg.sent.length, 2);
  assert.match(tg.sent[1].body.text, /心跳恢复/);
  const status = await (await worker.fetch(new Request("https://monitor.example/status", { headers: { authorization: `Bearer ${KEY}` } }), e)).json();
  assert.equal(status.lastBeatAt, 11 * MIN);
  assert.equal(status.beat.commit, "abc1234");
});

test("monitor (#319): without Telegram configured the alert is logged and retried at the next check", async (t) => {
  const logs = [];
  t.mock.method(console, "error", (entry) => logs.push(entry));
  const { e, storage, clock } = env({ ALERT_TELEGRAM: "on", TELEGRAM_BOT_TOKEN: "" });
  await worker.fetch(post(beat()), e);
  const m = new Monitor({ storage }, e, { now: () => clock.now });
  for (const minute of [4, 5]) { clock.now = minute * MIN; await m.alarm(); }
  assert.deepEqual(logs.map((l) => [l.event, l.reason, l.rule]), [["alert_unsent", "not_configured", "stale"], ["alert_unsent", "not_configured", "stale"]]);
});

test("monitor (#319): a recovery Telegram rejected is sent once Telegram works again", async () => {
  const { e, storage, clock } = env({ ALERT_TELEGRAM: "on" });
  let up = true;
  const sent = [];
  const tg = async (_url, init) => { if (!up) return new Response("no", { status: 502 }); sent.push(JSON.parse(init.body).text); return new Response("{}"); };
  const m = () => new Monitor({ storage }, e, { now: () => clock.now, fetch: tg });
  await m().fetch(new Request("https://monitor/beat", { method: "POST", body: JSON.stringify(beat()) }));
  for (const minute of [4, 5]) { clock.now = minute * MIN; await m().alarm(); }
  assert.equal(sent.length, 1);
  up = false;
  clock.now = 6 * MIN;
  await m().fetch(new Request("https://monitor/beat", { method: "POST", body: JSON.stringify(beat()) }));
  up = true;
  clock.now = 7 * MIN;
  await m().fetch(new Request("https://monitor/beat", { method: "POST", body: JSON.stringify(beat()) }));
  assert.equal(sent.length, 2);
  assert.match(sent[1], /心跳恢复/);
});

test("notify (#319): a Telegram failure is reported without the bot token or the error text", async (t) => {
  const logs = [];
  t.mock.method(console, "error", (entry) => logs.push(entry));
  const notice = { rule: "stale", kind: "alert", text: "x" };
  const base = { ALERT_TELEGRAM: "on", TELEGRAM_BOT_TOKEN: "s3cret", TELEGRAM_CHAT_ID: "1" };
  assert.equal(await notify(base, notice, async () => new Response("no", { status: 401 })), false);
  assert.equal(await notify(base, notice, async (url) => { throw new TypeError(`fetch failed ${url}`); }), false);
  assert.deepEqual(logs.map((l) => [l.reason, l.status]), [["telegram_status", 401], ["TypeError", undefined]]);
  assert.ok(!JSON.stringify(logs).includes("s3cret"));
});

const hookNotice = { rule: "stale", kind: "alert", text: "源站 4 分钟没有心跳" };
const telegramBody = (text) => ({ chat_id: "42", text, disable_web_page_preview: true });

test("notify (#424): with the Telegram switch on and no webhook, the Telegram request is unchanged", async () => {
  const calls = [];
  const ok = await notify({ LABEL: "生产", ALERT_TELEGRAM: "on", TELEGRAM_BOT_TOKEN: "bot-token", TELEGRAM_CHAT_ID: "42" }, hookNotice, async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body, redirect: init.redirect, signal: init.signal });
    return new Response("{}");
  });
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.telegram.org/botbot-token/sendMessage");
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].headers, { "content-type": "application/json" });
  assert.equal(calls[0].body, JSON.stringify(telegramBody("[qqbot 生产] 源站 4 分钟没有心跳")));
  assert.equal(calls[0].redirect, undefined);
  assert.ok(calls[0].signal instanceof AbortSignal);
});

test("notify (#424): webhook JSON uses the shared fields, and the auth header is optional", async () => {
  const cases = [
    [{ ALERT_WEBHOOK_HEADER: "X-Webhook-Token", ALERT_WEBHOOK_HEADER_VALUE: "hook-token" }, "X-Webhook-Token", "hook-token"],
    [{ ALERT_WEBHOOK_HEADER: "Authorization", ALERT_WEBHOOK_HEADER_VALUE: "Bearer hook-token" }, "Authorization", "Bearer hook-token"],
    [{}, undefined, undefined],
    [{ ALERT_WEBHOOK_HEADER: "", ALERT_WEBHOOK_HEADER_VALUE: "" }, undefined, undefined],
  ];
  for (const [over, header, value] of cases) {
    const calls = [];
    const ok = await notify({ LABEL: "12345678901234567890EXTRA", TELEGRAM_BOT_TOKEN: "bot-token", TELEGRAM_CHAT_ID: "42", ALERT_WEBHOOK_URL: "  https://alerts.example/hook  ", ...over }, { ...hookNotice, kind: "recover" }, async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body), redirect: init.redirect, signal: init.signal });
      return new Response("{}");
    });
    assert.equal(ok, true);
    assert.equal(calls.length, 1, "Telegram stays off unless the switch is on");
    assert.equal(calls[0].url, "https://alerts.example/hook");
    assert.equal(calls[0].headers["content-type"], "application/json");
    assert.equal(header ? calls[0].headers[header] : undefined, value);
    assert.equal(calls[0].redirect, "manual");
    assert.ok(calls[0].signal instanceof AbortSignal);
    assert.deepEqual({ ...calls[0].body, ts: "TS" }, {
      source: "monitor", type: "stale", env: "12345678901234567890", ts: "TS", detail: "源站 4 分钟没有心跳",
    });
    assert.match(calls[0].body.ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  }
});

test("notify (#424): Telegram is off by default and only sends when the switch is on", async (t) => {
  const urlsFor = async (over) => {
    const urls = [];
    await notify({ LABEL: "生产", TELEGRAM_BOT_TOKEN: "bot-token", TELEGRAM_CHAT_ID: "42", ALERT_WEBHOOK_URL: "https://alerts.example/hook", ...over }, hookNotice, async (url) => {
      urls.push(url);
      return new Response("{}");
    });
    return urls;
  };
  const hook = ["https://alerts.example/hook"];
  const both = ["https://alerts.example/hook", "https://api.telegram.org/botbot-token/sendMessage"];
  assert.deepEqual(await urlsFor({}), hook);
  for (const off of ["off", "OFF", "0", "false", "no", "yes", ""]) assert.deepEqual(await urlsFor({ ALERT_TELEGRAM: off }), hook, JSON.stringify(off));
  for (const on of ["on", "ON", "1", "true", " true "]) assert.deepEqual(await urlsFor({ ALERT_TELEGRAM: on }), both, on);
  const logs = [];
  t.mock.method(console, "error", (entry) => logs.push(entry));
  const urls = [];
  assert.equal(await notify({ TELEGRAM_BOT_TOKEN: "bot-token", TELEGRAM_CHAT_ID: "42" }, hookNotice, async (url) => { urls.push(url); return new Response("{}"); }), false);
  assert.deepEqual(urls, []);
  assert.deepEqual(logs.map((l) => l.reason), ["not_configured"]);
});

test("notify (#424): a bad auth header is not sent, and failures omit the address, name and value", async (t) => {
  const logs = [];
  t.mock.method(console, "error", (entry) => logs.push(entry));
  const secret = { ALERT_WEBHOOK_URL: "https://alerts.example/hook?token=hook-token", ALERT_WEBHOOK_HEADER: "X-Secret-Name", ALERT_WEBHOOK_HEADER_VALUE: "hook-token", LABEL: "生产" };
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, headers: init.headers }); return new Response("body mentions hook-token and alerts.example", { status: 502 }); };
  assert.equal(await notify(secret, hookNotice, fetch), false);
  assert.equal(calls[0].headers["X-Secret-Name"], "hook-token");
  assert.equal(await notify(secret, hookNotice, async () => new Response("", { status: 302 })), false);
  assert.equal(await notify(secret, hookNotice, async (url) => { throw new TypeError(`fetch failed ${url}`); }), false);
  const timeout = new Error("The operation was aborted due to timeout");
  timeout.name = "TimeoutError";
  assert.equal(await notify(secret, hookNotice, async () => { throw timeout; }), false);
  for (const bad of [
    { ALERT_WEBHOOK_HEADER: "X-Secret-Name", ALERT_WEBHOOK_HEADER_VALUE: "" },
    { ALERT_WEBHOOK_HEADER: "", ALERT_WEBHOOK_HEADER_VALUE: "hook-token" },
    { ALERT_WEBHOOK_HEADER: "Bad Name", ALERT_WEBHOOK_HEADER_VALUE: "hook-token" },
    { ALERT_WEBHOOK_HEADER: "X-Secret-Name", ALERT_WEBHOOK_HEADER_VALUE: "hook-token\n" },
    { ALERT_WEBHOOK_HEADER: "Content-Type", ALERT_WEBHOOK_HEADER_VALUE: "hook-token" },
  ]) {
    const n = calls.length;
    assert.equal(await notify({ ...secret, ...bad }, hookNotice, fetch), false);
    assert.equal(calls.length, n, "invalid auth does not send");
  }
  assert.deepEqual(logs.map((l) => [l.reason, l.status, l.channel]), [
    ["webhook_status", 502, "webhook"],
    ["webhook_status", 302, "webhook"],
    ["TypeError", undefined, "webhook"],
    ["TimeoutError", undefined, "webhook"],
    ["webhook_auth", undefined, "webhook"],
    ["webhook_auth", undefined, "webhook"],
    ["webhook_auth", undefined, "webhook"],
    ["webhook_auth", undefined, "webhook"],
    ["webhook_auth", undefined, "webhook"],
  ]);
  const dumped = JSON.stringify(logs);
  assert.ok(!dumped.includes("hook-token"));
  assert.ok(!dumped.includes("alerts.example"));
  assert.ok(!dumped.includes("X-Secret-Name"));
  assert.ok(!dumped.includes("aborted"));
});

test("notify (#424): webhook failure retries even if Telegram accepted, and a Telegram failure does not retry a delivered webhook", async (t) => {
  const logs = [];
  const sent = [];
  t.mock.method(console, "error", (entry) => logs.push(entry));
  t.mock.method(console, "log", (entry) => sent.push(entry));
  const env = { LABEL: "生产", ALERT_TELEGRAM: "on", ALERT_WEBHOOK_URL: "https://alerts.example/hook", ALERT_WEBHOOK_HEADER: "X-Webhook-Token", ALERT_WEBHOOK_HEADER_VALUE: "hook-token", TELEGRAM_BOT_TOKEN: "s3cret", TELEGRAM_CHAT_ID: "42" };
  assert.equal(await notify(env, hookNotice, async (url) => new Response("no", { status: url.includes("telegram") ? 200 : 500 })), false);
  assert.deepEqual(logs.map((l) => [l.reason, l.channel]), [["webhook_status", "webhook"]]);
  assert.deepEqual(sent, []);
  logs.length = 0;
  assert.equal(await notify(env, hookNotice, async (url) => new Response("no", { status: url.includes("telegram") ? 500 : 200 })), true);
  assert.deepEqual(logs.map((l) => [l.reason, l.channel]), [["telegram_status", "telegram"]]);
  assert.deepEqual(sent.map((l) => l.event), ["alert_sent"]);
  const dumped = JSON.stringify(logs);
  assert.ok(!dumped.includes("s3cret"));
  assert.ok(!dumped.includes("hook-token"));
});

test("monitor (#424): an alarm posts only the webhook, and a recovery uses the same type", async () => {
  const { e, storage, tg, clock } = env({ ALERT_WEBHOOK_URL: "https://alerts.example/hook", ALERT_WEBHOOK_HEADER: "X-Webhook-Token", ALERT_WEBHOOK_HEADER_VALUE: "hook-token" });
  for (let m = 0; m <= 2; m++) { clock.now = m * MIN; assert.equal((await worker.fetch(post(beat()), e)).status, 204); }
  for (let m = 3; m <= 10; m++) { clock.now = m * MIN; storage.fire(); await new Monitor({ storage }, e, { now: () => clock.now, fetch: tg.fetch }).alarm(); }
  clock.now = 11 * MIN;
  await worker.fetch(post(beat()), e);
  assert.deepEqual(tg.sent.map((s) => s.url), ["https://alerts.example/hook", "https://alerts.example/hook"]);
  const [alertHook, recoverHook] = tg.sent;
  assert.equal(alertHook.headers["X-Webhook-Token"], "hook-token");
  assert.equal(alertHook.redirect, "manual");
  assert.equal(alertHook.body.source, "monitor");
  assert.equal(alertHook.body.type, "stale");
  assert.equal(alertHook.body.env, "生产");
  assert.match(alertHook.body.detail, /^Mac mini 转发程序 \d+ 分钟没有心跳/);
  assert.equal(recoverHook.body.type, "stale");
  assert.match(recoverHook.body.detail, /心跳恢复/);
  assert.equal(Object.keys(alertHook.body).sort().join(), "detail,env,source,ts,type");
});

test("monitor (#424): a failed webhook is retried at the next check", async () => {
  const { e, storage, clock } = env({ ALERT_WEBHOOK_URL: "https://alerts.example/hook" });
  const sent = [];
  let up = false;
  const fetch = async (url) => { sent.push(url); return new Response("no", { status: up ? 200 : 502 }); };
  const m = () => new Monitor({ storage }, e, { now: () => clock.now, fetch });
  await m().fetch(new Request("https://monitor/beat", { method: "POST", body: JSON.stringify(beat()) }));
  for (const minute of [4, 5]) { clock.now = minute * MIN; await m().alarm(); }
  assert.deepEqual(sent, ["https://alerts.example/hook", "https://alerts.example/hook"]);
  up = true;
  clock.now = 6 * MIN;
  await m().alarm();
  assert.equal(sent.length, 3);
});

test("monitor (#424): POST /test-alert sends one fixed webhook and ignores the caller's body", async () => {
  const { e, storage, tg } = env({ ALERT_WEBHOOK_URL: "https://alerts.example/hook", ALERT_WEBHOOK_HEADER: "Authorization", ALERT_WEBHOOK_HEADER_VALUE: "Bearer hook-token" });
  const call = (init = {}) => worker.fetch(new Request("https://monitor.example/test-alert", { method: "POST", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: JSON.stringify({ detail: "群号 123456789", type: "backlog" }), ...init }), e);
  assert.equal((await worker.fetch(new Request("https://monitor.example/test-alert", { method: "POST" }), e)).status, 401);
  assert.equal((await worker.fetch(new Request("https://monitor.example/test-alert", { method: "POST", headers: { authorization: "Bearer wrong" } }), e)).status, 401);
  assert.equal((await worker.fetch(new Request("https://monitor.example/test-alert", { method: "POST", headers: { authorization: `Bearer ${KEY}` } }), { ...e, HEARTBEAT_KEY: "" })).status, 503);
  assert.equal((await call({ body: "x".repeat(5000) })).status, 400);
  assert.equal(tg.sent.length, 0, "an oversized body is refused before the alert is sent");
  assert.equal((await call()).status, 204);
  assert.equal(storage.data.size, 0, "a test alert does not change heartbeat state");
  assert.equal(tg.sent.length, 1);
  assert.equal(tg.sent[0].url, "https://alerts.example/hook");
  assert.equal(tg.sent[0].headers.Authorization, "Bearer hook-token");
  assert.equal(tg.sent[0].body.source, "monitor");
  assert.equal(tg.sent[0].body.type, "test");
  assert.equal(tg.sent[0].body.env, "生产");
  assert.equal(tg.sent[0].body.detail, "测试告警：用来确认 webhook 收得到，不代表源站故障。");
  assert.ok(!JSON.stringify(tg.sent).includes("123456789"));
  tg.sent[0] = { ...tg.sent[0], body: null };
  const down = env({ ALERT_WEBHOOK_URL: "https://alerts.example/hook" });
  down.e.MONITOR = { idFromName: (n) => n, get: () => ({ fetch: (url, init) => new Monitor({ storage: down.storage }, down.e, { fetch: async () => new Response("no", { status: 502 }) }).fetch(new Request(url, init)) }) };
  assert.equal((await worker.fetch(new Request("https://monitor.example/test-alert", { method: "POST", headers: { authorization: `Bearer ${KEY}` } }), down.e)).status, 502);
});

test("notify (#1080): a raw token becomes Bearer; a custom header is unchanged", async (t) => {
  const token = "synthetic-webhook-token";
  const prefixed = `Bearer ${token}`;
  const logs = [];
  t.mock.method(console, "error", (entry) => logs.push(entry));
  t.mock.method(console, "log", (entry) => logs.push(entry));
  const base = { LABEL: "生产", ALERT_WEBHOOK_URL: "https://alerts.example/hook" };
  const cases = [
    ["raw token", { ALERT_WEBHOOK_TOKEN: token }, "Authorization", `Bearer ${token}`],
    ["already prefixed", { ALERT_WEBHOOK_TOKEN: prefixed }, "Authorization", prefixed],
    ["prefixed any case", { ALERT_WEBHOOK_TOKEN: `bEaReR ${token}` }, "Authorization", `bEaReR ${token}`],
    ["trimmed raw token", { ALERT_WEBHOOK_TOKEN: `  ${token}  ` }, "Authorization", `Bearer ${token}`],
    ["trimmed prefixed token", { ALERT_WEBHOOK_TOKEN: `  ${prefixed}  ` }, "Authorization", prefixed],
    ["custom header", { ALERT_WEBHOOK_HEADER: "X-Webhook-Token", ALERT_WEBHOOK_HEADER_VALUE: token }, "X-Webhook-Token", token],
    ["custom value keeps spaces", { ALERT_WEBHOOK_HEADER: "X-Webhook-Token", ALERT_WEBHOOK_HEADER_VALUE: ` ${token} ` }, "X-Webhook-Token", ` ${token} `],
    ["custom wins over token", { ALERT_WEBHOOK_HEADER: "X-Webhook-Token", ALERT_WEBHOOK_HEADER_VALUE: token, ALERT_WEBHOOK_TOKEN: `other-${token}` }, "X-Webhook-Token", token],
    ["custom authorization raw value", { ALERT_WEBHOOK_HEADER: "Authorization", ALERT_WEBHOOK_HEADER_VALUE: token }, "Authorization", token],
    ["custom authorization already prefixed", { ALERT_WEBHOOK_HEADER: "Authorization", ALERT_WEBHOOK_HEADER_VALUE: prefixed }, "Authorization", prefixed],
    ["no token", {}, undefined, undefined],
    ["blank token", { ALERT_WEBHOOK_TOKEN: "   " }, undefined, undefined],
  ];
  for (const [name, over, header, value] of cases) {
    const calls = [];
    const ok = await notify({ ...base, ...over }, hookNotice, async (_url, init) => {
      calls.push(init.headers);
      return new Response("{}");
    });
    assert.equal(ok, true, name);
    assert.equal(calls.length, 1, name);
    assert.equal(calls[0]["content-type"], "application/json", name);
    assert.equal(calls[0].Authorization, header === "Authorization" ? value : undefined, name);
    if (header && header !== "Authorization") assert.equal(calls[0][header], value, name);
  }
  for (const [name, over] of [
    ["token line break", { ALERT_WEBHOOK_TOKEN: `${token}\nextra` }],
    ["half header plus token", { ALERT_WEBHOOK_HEADER: "X-Webhook-Token", ALERT_WEBHOOK_TOKEN: token }],
  ]) {
    let called = 0;
    assert.equal(await notify({ ...base, ...over }, hookNotice, async () => { called++; return new Response("{}"); }), false, name);
    assert.equal(called, 0, name);
  }
  assert.equal(JSON.stringify(logs).includes(token), false);
});
