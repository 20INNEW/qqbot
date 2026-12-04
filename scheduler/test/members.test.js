import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Router } from "../../connector/worker/index.js";
import { PROTOCOL_VERSION } from "../../connector/lib/protocol.js";
import { MEMBERSHIP_REFRESH } from "../../src/accounts/membership.js";
import { MEMBER_REFRESH } from "../lib/catalog.js";
import { SCHEDULER_HEADER } from "../lib/contract.js";
import { publicGroups, routerLookup, runMemberRefresh } from "../lib/members.js";
import { handleFetch, handleScheduled } from "../lib/schedule.js";

const repo = path.join(import.meta.dirname, "..", "..");
const KEY = "k".repeat(43);
const T0 = Date.parse("2026-10-15T12:25:00Z");
const HOUR = 3600_000;
// Synthetic ids only. Real group and QQ numbers never go in the repository.
const GROUP_A = 900001;
const GROUP_B = 900002;
const QQ = { stay: 800000001, left: 800000002, fresh: 800000003, other: 800000004, unbound: 800000005 };

/** The native D1 binding's shape over node:sqlite: all() returns { results }, batch() is all or nothing. */
function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(path.join(repo, "gateway/migrations/0001_accounts.sql"), "utf8"));
  db.exec(fs.readFileSync(path.join(repo, "gateway/migrations/0002_membership_checked.sql"), "utf8"));
  const statement = (sql, values = []) => ({
    sql,
    values,
    bind: (...next) => statement(sql, next),
    first: async () => { const row = db.prepare(sql).get(...values); return row ? { ...row } : null; },
    all: async () => ({ results: db.prepare(sql).all(...values).map((row) => ({ ...row })) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...values).changes) } }),
  });
  return {
    db,
    prepare: (sql) => statement(sql),
    async batch(list) {
      db.exec("BEGIN");
      try {
        const out = list.map((s) => ({ meta: { changes: Number(db.prepare(s.sql).run(...s.values).changes) } }));
        db.exec("COMMIT");
        return out;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function seed(d1) {
  const iso = (ms) => new Date(ms).toISOString();
  let n = 0;
  const bind = (qq, checkedAt, inGroup = 1, status = "bound") => {
    n++;
    d1.db.prepare("INSERT INTO users VALUES (?,?,?,'active')").run(`u${n}`, `user${n}.test`, iso(T0 - 100 * HOUR));
    d1.db.prepare("INSERT INTO qq_bindings(user_id,qq_id,status,bound_at,unbound_at) VALUES (?,?,?,?,?)").run(`u${n}`, qq, status, iso(T0 - 50 * HOUR), status === "bound" ? null : iso(T0 - 45 * HOUR));
    d1.db.prepare("INSERT INTO group_membership VALUES (?,?,?)").run(qq, inGroup, iso(checkedAt));
  };
  bind(QQ.left, T0 - 30 * HOUR);
  bind(QQ.stay, T0 - 20 * HOUR);
  bind(QQ.other, T0 - 14 * HOUR);
  bind(QQ.fresh, T0 - 1 * HOUR);
  bind(QQ.unbound, T0 - 40 * HOUR, 1, "unbound");
}

const membership = (d1, qq) => d1.db.prepare("SELECT in_group, checked_at FROM group_membership WHERE qq_id=?").get(qq);
const events = (d1) => d1.db.prepare("SELECT user_id, type FROM account_events ORDER BY seq").all().map((row) => ({ ...row }));

/** A routing-DO namespace that answers /act from a table: group -> Set of members. */
function fakeRouter(members, over = {}) {
  const calls = [];
  return {
    calls,
    idFromName: (name) => name,
    get: (id) => ({
      fetch: async (request) => {
        assert.equal(id, "main");
        assert.equal(new URL(request.url).pathname, "/act");
        const body = await request.json();
        calls.push(body);
        if (over.code) return Response.json({ code: over.code });
        const { group_id: group, user_id: user } = body.params;
        if (!members[group]?.has(user)) return Response.json({ code: "REJECTED", status: "failed", retcode: 100, data: null });
        return Response.json({ code: "OK", status: "ok", retcode: 0, data: { user_id: user, group_id: group } });
      },
    }),
  };
}

function capture(t) {
  const lines = [];
  t.mock.method(console, "log", (entry) => lines.push(entry));
  t.mock.method(console, "error", (entry) => lines.push(entry));
  return lines;
}

const noIds = (value) => {
  const text = JSON.stringify(value);
  for (const id of [...Object.values(QQ), GROUP_A, GROUP_B]) assert.equal(text.includes(String(id)), false, `${id} leaked`);
};

test("member refresh (#334): stale bound members are re-checked oldest first through the routing DO; leaving records membership_lost", async (t) => {
  const lines = capture(t);
  const d1 = fakeD1();
  seed(d1);
  const router = fakeRouter({ [GROUP_A]: new Set([QQ.stay]), [GROUP_B]: new Set([QQ.other]) });
  const pauses = [];
  const alerts = [];
  const env = { ENVIRONMENT: "staging", DB: d1, ROUTER: router, PUBLIC_GROUPS: `${GROUP_A}, ${GROUP_B}, not-a-group` };
  const result = await runMemberRefresh(env, { now: () => T0, pause: async () => { pauses.push(1); }, alert: async (reason) => { alerts.push(reason); } });
  assert.deepEqual(result, { ok: true, listed: 3, checked: 3, failed: 0 });
  assert.deepEqual(router.calls.map((c) => c.params.user_id), [QQ.left, QQ.left, QQ.stay, QQ.other, QQ.other], "oldest first; every public group tried before 'not a member'");
  assert.ok(router.calls.every((c) => c.action === "get_group_member_info" && c.params.no_cache === true && c.timeoutMs === 10_000));
  assert.equal(pauses.length, 2, "no pause before the first lookup");
  assert.equal(membership(d1, QQ.left).in_group, 0);
  assert.equal(membership(d1, QQ.stay).in_group, 1);
  assert.equal(membership(d1, QQ.other).in_group, 1);
  assert.equal(membership(d1, QQ.stay).checked_at, new Date(T0).toISOString());
  assert.equal(membership(d1, QQ.fresh).checked_at, new Date(T0 - HOUR).toISOString(), "fresh records are not looked up");
  assert.equal(membership(d1, QQ.unbound).checked_at, new Date(T0 - 40 * HOUR).toISOString(), "unbound QQ ids are not looked up");
  assert.deepEqual(events(d1), [{ user_id: "u1", type: "membership_lost" }]);
  assert.deepEqual(alerts, []);
  noIds(result);
  noIds(lines);
  assert.deepEqual(lines, [{ event: "member_refresh", listed: 3, checked: 3, failed: 0 }]);
  // Second run: all fresh now.
  assert.deepEqual(await runMemberRefresh(env, { now: () => T0 + 60_000, pause: async () => {}, alert: async () => {} }), { ok: true, listed: 0, checked: 0, failed: 0 });
});

test("member refresh (#334): at most perRun lookups a run", async (t) => {
  capture(t);
  const d1 = fakeD1();
  for (let i = 1; i <= MEMBERSHIP_REFRESH.perRun + 5; i++) {
    d1.db.prepare("INSERT INTO users VALUES (?,?,?,'active')").run(`u${i}`, `user${i}.test`, "2026-01-01T00:00:00.000Z");
    d1.db.prepare("INSERT INTO qq_bindings(user_id,qq_id,status,bound_at) VALUES (?,?,'bound',?)").run(`u${i}`, 700000000 + i, "2026-01-01T00:00:00.000Z");
    d1.db.prepare("INSERT INTO group_membership VALUES (?,1,?)").run(700000000 + i, new Date(T0 - 13 * HOUR - i * 1000).toISOString());
  }
  const router = fakeRouter({});
  const result = await runMemberRefresh({ ENVIRONMENT: "staging", DB: d1, ROUTER: router, PUBLIC_GROUPS: String(GROUP_A) }, { now: () => T0, pause: async () => {}, alert: async () => {} });
  assert.equal(result.listed, MEMBERSHIP_REFRESH.perRun);
  assert.equal(router.calls.length, MEMBERSHIP_REFRESH.perRun);
});

test("member refresh (#334): NapCat offline keeps every record and alerts once with a code", async (t) => {
  const lines = capture(t);
  const d1 = fakeD1();
  seed(d1);
  const before = d1.db.prepare("SELECT * FROM group_membership ORDER BY qq_id").all().map((row) => ({ ...row }));
  const alerts = [];
  const env = { ENVIRONMENT: "staging", DB: d1, ROUTER: fakeRouter({}, { code: "NOT_CONNECTED" }), PUBLIC_GROUPS: String(GROUP_A) };
  const result = await runMemberRefresh(env, { now: () => T0, pause: async () => {}, alert: async (reason) => { alerts.push(reason); } });
  assert.deepEqual(result, { ok: false, reason: "lookup_failed", listed: 3, checked: 0, failed: 3 });
  assert.deepEqual(alerts, ["lookup_failed"]);
  assert.deepEqual(d1.db.prepare("SELECT * FROM group_membership ORDER BY qq_id").all().map((row) => ({ ...row })), before);
  assert.deepEqual(events(d1), []);
  noIds(lines);
});

test("member refresh (#334): a D1 failure alerts d1_failed; missing config or other environments do nothing", async (t) => {
  const lines = capture(t);
  const alerts = [];
  const broken = { prepare: () => { throw new Error("D1_ERROR: secret detail"); } };
  const router = fakeRouter({});
  const failed = await runMemberRefresh({ ENVIRONMENT: "staging", DB: broken, ROUTER: router, PUBLIC_GROUPS: String(GROUP_A) }, { alert: async (reason) => { alerts.push(reason); } });
  assert.deepEqual(failed, { ok: false, reason: "d1_failed" });
  assert.deepEqual(alerts, ["d1_failed"]);
  assert.equal(JSON.stringify(lines).includes("secret detail"), false);
  const d1 = fakeD1();
  for (const env of [
    { ENVIRONMENT: "staging", DB: d1, ROUTER: router },
    { ENVIRONMENT: "staging", DB: d1, ROUTER: router, PUBLIC_GROUPS: "abc" },
    { ENVIRONMENT: "staging", ROUTER: router, PUBLIC_GROUPS: String(GROUP_A) },
    { ENVIRONMENT: "staging", DB: d1, PUBLIC_GROUPS: String(GROUP_A) },
  ]) assert.deepEqual(await runMemberRefresh(env, { alert: async (reason) => { alerts.push(reason); } }), { ok: false, reason: "not_configured" });
  assert.deepEqual(await runMemberRefresh({ ENVIRONMENT: "production", DB: d1, ROUTER: router, PUBLIC_GROUPS: String(GROUP_A) }), { ok: false, reason: "not_staging" });
  assert.deepEqual(alerts, ["d1_failed"], "skips are not alerts");
  assert.equal(router.calls.length, 0);
  assert.deepEqual(publicGroups(` ${GROUP_A},${GROUP_B} 0 -1 1e3 `), [GROUP_A, GROUP_B]);
});

test("member refresh (#334): its cron runs in the Worker without a Workflow; /trigger answers counts only", async (t) => {
  const lines = capture(t);
  const created = [];
  const env = { ENVIRONMENT: "staging", SCHEDULER_KEY: KEY, TASK_WORKFLOW: { create: async (item) => { created.push(item); } } };
  assert.deepEqual(await handleScheduled({ cron: MEMBER_REFRESH.cron, scheduledTime: T0 }, env), { ok: false, reason: "not_configured" });
  assert.equal(created.length, 0);
  const d1 = fakeD1();
  seed(d1);
  const trigger = (key = KEY) => new Request("https://scheduler.example/trigger", { method: "POST", headers: { [SCHEDULER_HEADER]: key, "content-type": "application/json" }, body: JSON.stringify({ task: MEMBER_REFRESH.id }) });
  const configured = { ...env, DB: d1, ROUTER: fakeRouter({ [GROUP_A]: new Set([QQ.stay, QQ.other, QQ.left]) }), PUBLIC_GROUPS: String(GROUP_A) };
  t.mock.method(globalThis, "setTimeout", (fn) => { fn(); return 0; });
  // The seeded ages are relative to T0; on the wall clock the "fresh" row turns stale 11 hours later.
  t.mock.method(Date, "now", () => T0);
  const response = await handleFetch(trigger(), configured);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body, { ok: true, listed: 3, checked: 3, failed: 0 });
  noIds(body);
  noIds(lines);
  assert.equal(created.length, 0);
  assert.equal((await handleFetch(trigger("wrong"), configured)).status, 401);
});

test("member refresh (#849): production runs it only with ALLOW_PRODUCTION=on; the #333 origin tasks stay staging-only", async (t) => {
  capture(t);
  t.mock.method(globalThis, "setTimeout", (fn) => { fn(); return 0; });
  t.mock.method(Date, "now", () => T0);
  const created = [];
  const production = () => {
    const d1 = fakeD1();
    seed(d1);
    return {
      ENVIRONMENT: "production", ALLOW_PRODUCTION: "on", SCHEDULER_KEY: KEY, DB: d1, PUBLIC_GROUPS: String(GROUP_A),
      ROUTER: fakeRouter({ [GROUP_A]: new Set([QQ.stay, QQ.other, QQ.left]) }),
      TASK_WORKFLOW: { create: async (item) => { created.push(item); } },
      SCHEDULER: { idFromName() { throw new Error("do"); }, get() { throw new Error("do"); } },
    };
  };
  const post = (pathname, body) => new Request(`https://scheduler.example${pathname}`, { method: "POST", headers: { [SCHEDULER_HEADER]: KEY, "content-type": "application/json" }, body: JSON.stringify(body) });
  for (const value of [undefined, "", "1", "true", "ON"]) {
    const env = { ...production(), ALLOW_PRODUCTION: value };
    assert.deepEqual(await runMemberRefresh(env), { ok: false, reason: "not_staging" }, `ALLOW_PRODUCTION=${value}`);
    assert.deepEqual(await handleScheduled({ cron: MEMBER_REFRESH.cron, scheduledTime: T0 }, env), { created: false, reason: "not_staging" });
    assert.equal((await handleFetch(post("/trigger", { task: MEMBER_REFRESH.id }), env)).status, 404);
    assert.equal(env.ROUTER.calls.length, 0);
  }
  assert.deepEqual(await handleScheduled({ cron: MEMBER_REFRESH.cron, scheduledTime: T0 }, production()), { ok: true, listed: 3, checked: 3, failed: 0 });
  const response = await handleFetch(post("/trigger", { task: MEMBER_REFRESH.id }), production());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, listed: 3, checked: 3, failed: 0 });
  // Allowed production rejects removed tasks and routes.
  const allowed = production();
  assert.deepEqual(await handleScheduled({ cron: "0 */3 * * *", scheduledTime: T0 }, allowed), { created: false, reason: "no_task" });
  assert.equal((await handleFetch(post("/trigger", { task: "knowledge" }), allowed)).status, 400);
  assert.equal((await handleFetch(post("/events/corpus", { deployment: "dpl_abc" }), allowed)).status, 404);
  assert.equal(created.length, 0);
});

test("member refresh (#334): the routing DO's /act lets get_group_member_info through to the connector", async () => {
  const sql = new DatabaseSync(":memory:");
  const storage = {
    exec(query, ...bindings) {
      if (!bindings.length && query.includes(";")) { sql.exec(query); return { toArray: () => [], rowsWritten: 0 }; }
      const stmt = sql.prepare(query);
      if (/^\s*select/i.test(query)) { const rows = stmt.all(...bindings).map((r) => ({ ...r })); return { toArray: () => rows, rowsWritten: 0 }; }
      return { toArray: () => [], rowsWritten: Number(stmt.run(...bindings).changes) };
    },
  };
  let att = null;
  const ws = { sent: [], send(m) { this.sent.push(JSON.parse(m)); }, close() {}, serializeAttachment(v) { att = structuredClone(v); }, deserializeAttachment() { return att && structuredClone(att); } };
  const ctx = { storage: { sql: storage }, getWebSockets: () => [ws], acceptWebSocket() {}, setWebSocketAutoResponse() {} };
  const router = new Router(ctx, { ENVIRONMENT: "staging" });
  await router.webSocketMessage(ws, JSON.stringify({ type: "hello", version: PROTOCOL_VERSION, env: "staging", connectorId: "c1", selfId: 10001, napcat: true }));
  const ns = { idFromName: (name) => name, get: () => ({ fetch: (request) => router.fetch(request) }) };
  const lookup = routerLookup(ns);
  const answer = async (data, code = "OK") => {
    await new Promise((resolve) => setImmediate(resolve));
    const frame = ws.sent.filter((f) => f.type === "action").at(-1);
    assert.equal(frame.action, "get_group_member_info");
    assert.equal(frame.kind, "read");
    assert.equal(frame.timeoutMs, 10_000);
    await router.webSocketMessage(ws, JSON.stringify({ type: "result", id: frame.id, code, status: code === "OK" ? "ok" : "failed", retcode: code === "OK" ? 0 : 100, data }));
  };
  let pending = lookup(GROUP_A, QQ.stay);
  await answer({ user_id: QQ.stay, group_id: GROUP_A });
  assert.equal(await pending, true);
  pending = lookup(GROUP_A, QQ.left);
  await answer(null, "REJECTED");
  assert.equal(await pending, false);
  pending = lookup(GROUP_A, QQ.left);
  await answer({ user_id: QQ.stay }); // NapCat answered for someone else: not this member.
  assert.equal(await pending, false);
  await router.webSocketMessage(ws, JSON.stringify({ type: "napcat", connected: false }));
  await assert.rejects(lookup(GROUP_A, QQ.stay), /lookup_failed/);
});
