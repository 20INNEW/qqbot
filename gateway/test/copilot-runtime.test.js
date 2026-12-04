// #1391: the CopilotKit runtime on the gateway, offline. A fake AG-UI endpoint stands in for #1389, the threads are the
// real D1 tables (migrations/*.sql on node:sqlite), and every outbound fetch is recorded: there must be none.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { AGUI_ASK_PATH, COPILOT_RUNTIME_PATH, handleCopilotRuntime, lastQuestion } from "../worker/copilot-runtime.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const HOST = "qq.example";
const NOW = Date.parse("2026-10-31T08:00:00.000Z");

// Synthetic accounts only.
function database() {
  const db = new DatabaseSync(":memory:");
  for (const file of fs.readdirSync(path.join(here, "../migrations")).sort()) db.exec(fs.readFileSync(path.join(here, "../migrations", file), "utf8"));
  db.exec("INSERT INTO users(id, email, created_at, status) VALUES ('user-a','a@example.org','2026-10-01T00:00:00.000Z','active'),('user-b','b@example.org','2026-10-01T00:00:00.000Z','active')");
  return db;
}
// D1's result shapes over node:sqlite; the same stand-in as test/fake-d1.ts, which plain `node --test` cannot import.
function fakeD1(db) {
  const statement = (sql, values = []) => ({
    bind: (...v) => statement(sql, v),
    first: async () => { const row = db.prepare(sql).get(...values); return row ? { ...row } : null; },
    all: async () => ({ results: db.prepare(sql).all(...values).map((r) => ({ ...r })) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...values).changes) } }),
    exec: () => ({ meta: { changes: Number(db.prepare(sql).run(...values).changes) } }),
  });
  return {
    prepare: (sql) => statement(sql),
    async batch(list) {
      db.exec("BEGIN IMMEDIATE");
      try { const out = list.map((s) => s.exec()); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
  };
}

const sse = (events) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
/**
 * A fake #1389: records what the runtime sent and answers with a scripted AG-UI run. `write(input, text)` stands for
 * /api/agent/chat, the one writer of the thread: it stores the turn and returns the D1 thread id for the state snapshot.
 */
function fakeEndpoint(answers, write) {
  const seen = [];
  const aguiFetch = async (url, init) => {
    const input = JSON.parse(init.body);
    seen.push({ url: String(url), headers: new Headers(init.headers), input });
    const text = answers[seen.length - 1] ?? "好的";
    const threadId = write?.(input, text);
    return sse([
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: text.slice(0, 2) },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: text.slice(2) },
      { type: "TEXT_MESSAGE_END", messageId: "m1" },
      ...(threadId ? [{ type: "STATE_SNAPSHOT", snapshot: { jiajiaThreadId: threadId } }] : []),
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ]);
  };
  return { seen, aguiFetch };
}

const env = (db, over = {}) => ({ DB: fakeD1(db), ALLOWED_HOSTS: HOST, COPILOTKIT_AT_EDGE: "1", ...over });
const account = (userId) => async () => ({ who: { userId }, guest: false });
function runRequest(threadId, question, headers = {}) {
  return new Request(`https://${HOST}${COPILOT_RUNTIME_PATH}/agent/default/run`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream", cookie: "qb_session=synthetic", ...headers },
    body: JSON.stringify({ threadId, runId: `run-${Math.random()}`, messages: [{ id: "u1", role: "user", content: question }], tools: [], context: [], state: {}, forwardedProps: {} }),
  });
}
const eventsOf = (body) => body.split("\n\n").filter((b) => b.startsWith("data:")).map((b) => JSON.parse(b.slice(5)));
const D1_ID = "aB3dE5gH7jK9mN1p";
function seedThread(db, user, id, q, a) {
  db.prepare("INSERT OR IGNORE INTO agent_threads(user_id, id, origin, title, created_at, updated_at) VALUES (?,?,?,?,?,?)").run(user, id, "web", q, "2026-10-31T07:00:00.000Z", "2026-10-31T07:00:00.000Z");
  db.prepare("INSERT INTO agent_thread_turns SELECT ?,?,?,?,?,?").run(user, id, `turn-${Math.random().toString(36).slice(2)}`, "2026-10-31T07:00:00.000Z", q, a);
}
const turns = (db, user) => db.prepare("SELECT thread_id, question, answer FROM agent_thread_turns WHERE user_id=? ORDER BY at, rowid").all(user);

let outbound;
before(() => {
  // Any fetch that is not the injected AG-UI one is an outbound request to somewhere: record it and refuse.
  outbound = [];
  globalThis.fetch = async (url) => { outbound.push(String(url)); throw new Error(`outbound fetch refused: ${url}`); };
});

test("the runtime and the AG-UI endpoint sit under /api/agent/ag-ui, and the old /api/copilotkit is not answered (#1391)", async () => {
  assert.equal(COPILOT_RUNTIME_PATH, "/api/agent/ag-ui/copilotkit");
  assert.equal(AGUI_ASK_PATH, "/api/agent/ag-ui");
  const never = async () => assert.fail("gate must not run");
  assert.equal((await handleCopilotRuntime(new Request(`https://${HOST}/api/copilotkit/info`), env(database()), { gate: never })).status, 404);
});

test("the runtime hands a run to the AG-UI endpoint and relays its event stream unchanged", async () => {
  const db = database();
  const ep = fakeEndpoint(["你好，我是夹夹"]);
  const res = await handleCopilotRuntime(runRequest("thread-client-1", "缓存怎么做？"), env(db), { gate: account("user-a"), aguiFetch: ep.aguiFetch, now: () => NOW });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const events = eventsOf(await res.text());
  assert.deepEqual(events.map((e) => e.type), ["RUN_STARTED", "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END", "RUN_FINISHED"]);
  assert.equal(events.filter((e) => e.type === "TEXT_MESSAGE_CONTENT").map((e) => e.delta).join(""), "你好，我是夹夹");
  assert.equal(ep.seen.length, 1);
  assert.equal(new URL(ep.seen[0].url).pathname, AGUI_ASK_PATH);
  assert.equal(new URL(ep.seen[0].url).host, HOST);
  assert.equal(ep.seen[0].headers.get("cookie"), "qb_session=synthetic");
  assert.deepEqual(ep.seen[0].input.messages.map((m) => [m.role, m.content]), [["user", "缓存怎么做？"]]);
  assert.deepEqual(outbound, []);
});

test("one writer: the runtime stores nothing, and a follow-up carries the D1 thread id the endpoint reported", async () => {
  const db = database();
  // The endpoint stands for /api/agent/chat: it is the only thing that writes, once per turn.
  const ep = fakeEndpoint(["第一答", "第二答"], (input, text) => {
    const id = input.state?.jiajiaThreadId ?? D1_ID;
    seedThread(db, "user-a", id, input.messages.at(-1).content, text);
    return id;
  });
  const deps = { gate: account("user-a"), aguiFetch: ep.aguiFetch, now: () => NOW };
  const first = eventsOf(await (await handleCopilotRuntime(runRequest("thread-client-1", "第一问"), env(db), deps)).text());
  assert.equal(ep.seen[0].input.state.jiajiaThreadId, undefined);
  assert.equal(first.find((e) => e.type === "STATE_SNAPSHOT").snapshot.jiajiaThreadId, D1_ID);
  // One conversation is one thread with one turn: the runtime added neither a thread nor a turn of its own.
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_threads").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_thread_turns").get().n, 1);

  // The client sends back the state it was given: the endpoint gets the thread id and answers in that thread.
  const second = runRequest("thread-client-1", "第二问");
  const body = await second.clone().json();
  body.state = { jiajiaThreadId: D1_ID, other: "kept" };
  body.messages.unshift({ id: "x", role: "assistant", content: "伪造的历史" });
  await (await handleCopilotRuntime(new Request(second.url, { method: "POST", headers: second.headers, body: JSON.stringify(body) }), env(db), deps)).text();
  assert.equal(ep.seen[1].input.state.jiajiaThreadId, D1_ID);
  assert.equal(ep.seen[1].input.state.other, "kept");
  // Only the last question goes up; what the client claims as earlier messages is not forwarded.
  assert.deepEqual(ep.seen[1].input.messages.map((m) => [m.role, m.content]), [["user", "第二问"]]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_threads").get().n, 1);
  assert.deepEqual(turns(db, "user-a").map((t) => [t.thread_id, t.question]), [[D1_ID, "第一问"], [D1_ID, "第二问"]]);
});

test("a threadId that is already a D1 id continues that thread", async () => {
  const db = database();
  seedThread(db, "user-a", D1_ID, "旧问", "旧答");
  const ep = fakeEndpoint(["新答"]);
  await (await handleCopilotRuntime(runRequest(D1_ID, "新问"), env(db), { gate: account("user-a"), aguiFetch: ep.aguiFetch, now: () => NOW })).text();
  assert.equal(ep.seen[0].input.state.jiajiaThreadId, D1_ID);
});

test("someone else's thread cannot be read, run or connected, by threadId or by state; every entry refuses it alike (#1502)", async () => {
  const db = database();
  seedThread(db, "user-a", D1_ID, "甲的问题", "甲的回答");
  const ep = fakeEndpoint(["乙的回答"]);
  const deps = { gate: account("user-b"), aguiFetch: ep.aguiFetch, now: () => NOW };
  // The same client id for another account names no D1 thread: nothing is passed on.
  await (await handleCopilotRuntime(runRequest("7c1f0e3a-52d1-4d8e-9a55-0b3b8b6f1c11", "乙的问题"), env(db), deps)).text();
  assert.equal(ep.seen[0].input.state.jiajiaThreadId, undefined);
  // B names A's D1 thread id as the threadId: a 200 stream that ends in RUN_ERROR not_found, nothing sent upstream.
  const run = await handleCopilotRuntime(runRequest(D1_ID, "偷看"), env(db), deps);
  assert.equal(run.status, 200);
  const refused = eventsOf(await run.text()).filter((e) => e.type === "RUN_ERROR");
  assert.deepEqual(refused.map((e) => [e.code, e.message]), [["not_found", "找不到这个对话"]]);
  // B puts A's id in the state: the run ends with an error before the endpoint is called.
  const viaState = runRequest("7c1f0e3a-52d1-4d8e-9a55-0b3b8b6f1c11", "偷看");
  const body = await viaState.clone().json();
  body.state = { jiajiaThreadId: D1_ID };
  const stateRun = eventsOf(await (await handleCopilotRuntime(new Request(viaState.url, { method: "POST", headers: viaState.headers, body: JSON.stringify(body) }), env(db), deps)).text());
  assert.ok(stateRun.some((e) => e.type === "RUN_ERROR" && e.code === "not_found"));
  assert.equal(ep.seen.length, 1);
  const connectBody = (extra) => JSON.stringify({ threadId: "c1", runId: "r", messages: [], tools: [], context: [], state: {}, forwardedProps: {}, ...extra });
  for (const extra of [{ threadId: D1_ID }]) {
    const connect = await handleCopilotRuntime(new Request(`https://${HOST}${COPILOT_RUNTIME_PATH}/agent/default/connect`, { method: "POST", headers: { "content-type": "application/json" }, body: connectBody(extra) }), env(db), deps);
    const denied = eventsOf(await connect.text());
    assert.deepEqual(denied.map((e) => e.type), ["RUN_ERROR"]);
    assert.deepEqual([denied[0].code, denied[0].message], ["not_found", "找不到这个对话"]);
  }
  assert.deepEqual(turns(db, "user-a").map((t) => t.question), ["甲的问题"]);
});

test("connect replays the stored history of the account's own thread (the runtime gives connect the threadId only)", async () => {
  const db = database();
  seedThread(db, "user-a", D1_ID, "问一", "答一");
  const connect = (extra) => handleCopilotRuntime(new Request(`https://${HOST}${COPILOT_RUNTIME_PATH}/agent/default/connect`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ threadId: "thread-client-9", runId: "r", messages: [], tools: [], context: [], state: {}, forwardedProps: {}, ...extra }),
  }), env(db), { gate: account("user-a"), now: () => NOW });
  {
    const res = await connect({ threadId: D1_ID });
    assert.equal(res.status, 200);
    const events = eventsOf(await res.text());
    assert.deepEqual(events.find((e) => e.type === "MESSAGES_SNAPSHOT").messages.map((m) => [m.role, m.content]), [["user", "问一"], ["assistant", "答一"]]);
    assert.equal(events.find((e) => e.type === "STATE_SNAPSHOT").snapshot.jiajiaThreadId, D1_ID);
  }
  // A client id that names no thread has no history.
  const none = eventsOf(await (await connect({})).text());
  assert.deepEqual(none.find((e) => e.type === "MESSAGES_SNAPSHOT").messages, []);
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_thread_turns").get().n, 1);
});

test("a refusal from the gate is the response of /api/agent/chat, and no model run starts", async () => {
  const db = database();
  const ep = fakeEndpoint([]);
  for (const refusal of [
    new Response(JSON.stringify({ error: "登录后可以继续问夹夹", code: "login" }), { status: 401 }),
    new Response(JSON.stringify({ error: "今天的网页夹夹次数已用完，明天再来", code: "quota" }), { status: 429 }),
    new Response(JSON.stringify({ error: "请求过于频繁，请稍后再试" }), { status: 429, headers: { "retry-after": "60" } }),
  ]) {
    const res = await handleCopilotRuntime(runRequest("t", "问"), env(db), { gate: async () => refusal.clone(), aguiFetch: ep.aguiFetch });
    assert.equal(res.status, refusal.status);
    assert.equal(await res.text(), await refusal.text());
  }
  assert.equal(ep.seen.length, 0);
});

test("the gate runs for every request: a run is the only one that spends quota", async () => {
  const db = database();
  const calls = [];
  const gate = async (_req, _env, run) => { calls.push(run); return { who: { userId: "user-a" }, guest: false }; };
  const ep = fakeEndpoint(["好"]);
  await (await handleCopilotRuntime(runRequest("t1", "问"), env(db), { gate, aguiFetch: ep.aguiFetch, now: () => NOW })).text();
  await handleCopilotRuntime(new Request(`https://${HOST}${COPILOT_RUNTIME_PATH}/info`), env(db), { gate, aguiFetch: ep.aguiFetch });
  assert.deepEqual(calls, [true, false]);
});

test("a guest: one free question without a thread, the spent cookie once it has run, and no follow-up", async () => {
  const db = database();
  const ep = fakeEndpoint(["访客答"]);
  const guestGate = async () => ({ who: { guestKey: "k" }, guest: true, spentCookie: "qb_guest=1; HttpOnly; Secure" });
  const res = await handleCopilotRuntime(runRequest("g1", "访客问"), env(db), { gate: guestGate, aguiFetch: ep.aguiFetch, now: () => NOW });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("set-cookie"), /qb_guest=1/);
  await res.text();
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_thread_turns").get().n, 0);
  const followUp = runRequest("g1", "再问");
  const body = await followUp.clone().json();
  body.messages.unshift({ id: "a", role: "assistant", content: "访客答" });
  const second = await handleCopilotRuntime(new Request(followUp.url, { method: "POST", headers: followUp.headers, body: JSON.stringify(body) }), env(db), { gate: guestGate, aguiFetch: ep.aguiFetch });
  assert.equal(second.status, 401);
  assert.equal((await second.json()).code, "login");
  assert.equal(ep.seen.length, 1);
});

test("an empty or over-long question ends the run with RUN_ERROR and never reaches the endpoint", async () => {
  const db = database();
  const ep = fakeEndpoint([]);
  for (const q of ["   ", "问".repeat(2001)]) {
    const res = await handleCopilotRuntime(runRequest("t", q), env(db), { gate: account("user-a"), aguiFetch: ep.aguiFetch });
    const events = eventsOf(await res.text());
    assert.ok(events.some((e) => e.type === "RUN_ERROR" && e.code === "invalid_request"), q.slice(0, 3));
  }
  assert.equal(ep.seen.length, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_threads").get().n, 0);
});

test("a failed run passes its error through and writes nothing", async () => {
  const db = database();
  const failing = async (_u, init) => { const input = JSON.parse(init.body); return sse([{ type: "RUN_STARTED", threadId: input.threadId, runId: input.runId }, { type: "RUN_ERROR", code: "QUOTA", message: "额度" }]); };
  const res = await handleCopilotRuntime(runRequest("t", "问"), env(db), { gate: account("user-a"), aguiFetch: failing });
  assert.ok(eventsOf(await res.text()).some((e) => e.type === "RUN_ERROR"));
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_threads").get().n, 0);
});

test("a stream that goes quiet ends in RUN_ERROR instead of holding the client (the #1418 hang)", async () => {
  const db = database();
  let signal;
  const silent = async (_u, init) => {
    signal = init.signal;
    const input = JSON.parse(init.body);
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
      start(c) { c.enqueue(enc.encode(`data: ${JSON.stringify({ type: "RUN_STARTED", threadId: input.threadId, runId: input.runId })}\n\n`)); },
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const res = await handleCopilotRuntime(runRequest("t", "问"), env(db), { gate: account("user-a"), aguiFetch: silent, idleMs: 40 });
  const events = await Promise.race([res.text().then(eventsOf), new Promise((_, rej) => setTimeout(() => rej(new Error("run never ended")), 3000))]);
  assert.deepEqual(events.map((e) => e.type), ["RUN_STARTED", "RUN_ERROR"]);
  assert.equal(events[1].code, "timeout");
  assert.equal(signal?.aborted, true, "the upstream call is cancelled");
});

test("off by default, and only under its own path", async () => {
  const db = database();
  const never = async () => assert.fail("gate must not run");
  assert.equal((await handleCopilotRuntime(runRequest("t", "问"), env(db, { COPILOTKIT_AT_EDGE: undefined }), { gate: never })).status, 404);
  assert.equal((await handleCopilotRuntime(runRequest("t", "问"), env(db, { COPILOTKIT_AT_EDGE: "0" }), { gate: never })).status, 404);
  assert.equal((await handleCopilotRuntime(new Request(`https://${HOST}/api/agent/ag-ui/copilotkit-other/info`), env(db), { gate: never })).status, 404);
});

test("no request leaves the Worker: telemetry is off, and the AG-UI endpoint is called in this process, not over the network", async () => {
  const db = database();
  const ep = fakeEndpoint(["好"]);
  await (await handleCopilotRuntime(runRequest("t", "问"), env(db), { gate: account("user-a"), aguiFetch: ep.aguiFetch, now: () => NOW })).text();
  await (await handleCopilotRuntime(new Request(`https://${HOST}${COPILOT_RUNTIME_PATH}/info`), env(db), { gate: account("user-a"), aguiFetch: ep.aguiFetch })).text();
  assert.equal(process.env.COPILOTKIT_TELEMETRY_DISABLED, "true");
  assert.deepEqual(outbound, []);
  // Default wiring: the Worker's own handler gets a Request for the endpoint path. globalThis.fetch is never touched
  // (to its own origin, Cloudflare answers error 1042 or loops).
  const calls = [];
  const agent = async (request, e) => {
    calls.push({ path: new URL(request.url).pathname, host: new URL(request.url).host, cookie: request.headers.get("cookie"), env: e });
    const input = await request.json();
    return sse([{ type: "RUN_STARTED", threadId: input.threadId, runId: input.runId }, { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId }]);
  };
  const environment = env(db);
  const res = await handleCopilotRuntime(runRequest("t", "问"), environment, { gate: account("user-a"), agent, now: () => NOW });
  assert.deepEqual(eventsOf(await res.text()).map((e) => e.type), ["RUN_STARTED", "RUN_FINISHED"]);
  assert.deepEqual(calls.map((c) => [c.path, c.host, c.cookie]), [[AGUI_ASK_PATH, HOST, "qb_session=synthetic"]]);
  assert.equal(calls[0].env, environment);
  assert.deepEqual(outbound, []);
});

test("a run costs one request of the per-IP limit: the gate counts it, the in-process endpoint gets no limiter", async () => {
  const db = database();
  let counted = 0;
  const AUTH_LIMIT = { limit: async () => { counted++; return { success: true }; } };
  const seen = [];
  const agent = async (request, e) => {
    seen.push(e.AUTH_LIMIT);
    const input = await request.json();
    return sse([{ type: "RUN_STARTED", threadId: input.threadId, runId: input.runId }, { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId }]);
  };
  const environment = env(db, { WEB_AGENT_AT_EDGE: "1", AUTH_LIMIT });
  // The gate stands in for webAgentGate, which calls AUTH_LIMIT.limit once per POST.
  const gate = async (_req, e) => { await e.AUTH_LIMIT.limit({ key: "ip" }); return { who: { userId: "user-a" }, guest: false }; };
  await (await handleCopilotRuntime(runRequest("t", "问"), environment, { gate, agent, now: () => NOW })).text();
  assert.equal(counted, 1);
  assert.deepEqual(seen, [undefined]);
  assert.equal(environment.AUTH_LIMIT, AUTH_LIMIT, "the Worker's own env is not changed");
});

test("no agent or runtime is created while the module loads (Workers refuse random numbers in the global scope)", () => {
  // A fresh process that forbids every source of randomness, then imports the Worker modules. CopilotKit PR #3550.
  const source = `
    const refuse = () => { throw new Error("random in global scope"); };
    Math.random = refuse;
    globalThis.crypto.randomUUID = refuse;
    globalThis.crypto.getRandomValues = refuse;
    const m = await import(${JSON.stringify(path.join(here, "../worker/copilot-runtime.js"))});
    await import(${JSON.stringify(path.join(here, "../worker/copilot-threads.js"))});
    if (typeof m.handleCopilotRuntime !== "function") throw new Error("missing handler");
    console.log("loaded");`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", source], { encoding: "utf8" });
  assert.match(out, /loaded/);
  // The static part: no top-level `new`, and the packages are imported only inside functions.
  const code = fs.readFileSync(path.join(here, "../worker/copilot-runtime.js"), "utf8");
  assert.doesNotMatch(code, /^(const|let|var)\s.*=\s*new\s/m);
  assert.doesNotMatch(code, /^import .*@(copilotkit|ag-ui)/m);
});

test("lastQuestion takes the last user message, text parts included", () => {
  assert.equal(lastQuestion([{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: [{ type: "text", text: "c" }, { type: "binary" }] }]), "c");
  assert.equal(lastQuestion([]), "");
  assert.equal(lastQuestion(undefined), "");
});
