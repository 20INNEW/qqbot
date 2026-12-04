import test from "node:test";
import assert from "node:assert/strict";
import { CRONS, MEMBER_REFRESH } from "../lib/catalog.js";
import { SCHEDULER_HEADER, parseTrigger } from "../lib/contract.js";
import { handleFetch, handleScheduled } from "../lib/schedule.js";

const KEY = "k".repeat(43);
const at = Date.parse("2026-10-15T00:25:00Z");

const env = (over = {}) => ({ ENVIRONMENT: "staging", SCHEDULER_KEY: KEY, ...over });
const trigger = (body, key = KEY) => new Request("https://scheduler.example/trigger", {
  method: "POST",
  headers: { [SCHEDULER_HEADER]: key, "content-type": "application/json" },
  body: JSON.stringify(body),
});

test("scheduler catalog & contract (#1742): only member-refresh is accepted", () => {
  assert.deepEqual([...CRONS], [MEMBER_REFRESH.cron]);
  assert.deepEqual(parseTrigger({ task: MEMBER_REFRESH.id }), { task: MEMBER_REFRESH.id });
  assert.equal(parseTrigger({ task: "knowledge" }), null);
  assert.equal(parseTrigger({ task: "entries-distill" }), null);
  assert.equal(parseTrigger({ task: MEMBER_REFRESH.id, extra: 1 }), null);
});

test("scheduler cron (#1742): unknown crons and unauthorized environments return no_task / not_staging", async () => {
  const staging = env();
  assert.deepEqual(await handleScheduled({ cron: "10 16 * * *", scheduledTime: at }, staging), { created: false, reason: "no_task" });
  const production = env({ ENVIRONMENT: "production" });
  assert.deepEqual(await handleScheduled({ cron: MEMBER_REFRESH.cron, scheduledTime: at }, production), { created: false, reason: "not_staging" });
});

test("scheduler trigger (#1742): checks environment, auth, path, and rejects removed tasks", async () => {
  assert.equal((await handleFetch(trigger({ task: MEMBER_REFRESH.id }), env({ ENVIRONMENT: "production" }))).status, 404);
  assert.equal((await handleFetch(trigger({ task: MEMBER_REFRESH.id }), env({ SCHEDULER_KEY: "" }))).status, 503);
  const staging = env();
  assert.equal((await handleFetch(trigger({ task: MEMBER_REFRESH.id }, "wrong"), staging)).status, 401);
  assert.equal((await handleFetch(trigger({ task: "knowledge" }), staging)).status, 400);
  assert.equal((await handleFetch(trigger({ task: MEMBER_REFRESH.id, note: "hello" }), staging)).status, 400);
  assert.equal((await handleFetch(new Request("https://scheduler.example/events/corpus", { method: "POST", headers: { [SCHEDULER_HEADER]: KEY, "content-type": "application/json" }, body: '{"deployment":"dpl_abc"}' }), staging)).status, 404);
  const doubled = new Headers({ "content-type": "application/json" });
  doubled.append(SCHEDULER_HEADER, KEY);
  doubled.append(SCHEDULER_HEADER, KEY);
  assert.equal((await handleFetch(new Request("https://scheduler.example/trigger", { method: "POST", headers: doubled, body: JSON.stringify({ task: MEMBER_REFRESH.id }) }), staging)).status, 401);
});
