import test from "node:test";
import assert from "node:assert/strict";
import { handleFetch, handleScheduled, handleScheduledKnowledgeGap, runKnowledgeGap, windowForCron, DAILY_CRON, WEEKLY_CRON } from "../lib/schedule.js";
import { callCloud, parseStepRequest, stepCaller, stepResponse } from "../lib/contract.js";
import { alertPayload, alertText, sendAlert } from "../lib/alert.js";

const KEY = "k".repeat(43);
const day = { kind: "daily", from: "2026-09-20", to: "2026-09-20" };

function workflow() {
  const created = [];
  return {
    created,
    async create({ id, params }) {
      if (created.some((item) => item.id === id)) throw Object.assign(new Error("Instance already exists"), { code: "instance_already_exists" });
      created.push({ id, params });
    },
  };
}
const env = (over = {}) => ({ ENVIRONMENT: "staging", REPORTS_STEP_KEY: KEY, REPORT_WORKFLOW: workflow(), ...over });
const trigger = (body, key = KEY) => new Request("https://reports.example/trigger", {
  method: "POST",
  headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
  body: JSON.stringify(body),
});

test("report worker (#332): trigger is active unless opted out, keyed, and creates one instance per window", async () => {
  const off = env({ ENVIRONMENT: "production", ALLOW_PRODUCTION: "off" });
  assert.equal((await handleFetch(trigger(day), off)).status, 404);
  assert.equal(off.REPORT_WORKFLOW.created.length, 0);
  const bare = env({ REPORTS_STEP_KEY: "" });
  assert.equal((await handleFetch(trigger(day), bare)).status, 503);
  const staging = env();
  assert.equal((await handleFetch(trigger(day, "wrong"), staging)).status, 401);
  assert.equal((await handleFetch(new Request("https://reports.example/trigger", { method: "GET", headers: { authorization: `Bearer ${KEY}` } }), staging)).status, 404);
  assert.equal((await handleFetch(trigger({ ...day, text: "群里的原话" }), staging)).status, 400);
  assert.equal((await handleFetch(trigger({ kind: "daily", from: "2026-09-01", to: "2026-09-02" }), staging)).status, 400);
  const ok = await handleFetch(trigger(day), staging);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { id: "daily-2026-09-20", created: true });
  const again = await handleFetch(trigger(day), staging);
  assert.deepEqual(await again.json(), { id: "daily-2026-09-20", created: false });
  assert.equal(staging.REPORT_WORKFLOW.created.length, 1);
  assert.deepEqual(staging.REPORT_WORKFLOW.created[0].params, day);
});

test("report worker (#332): cron uses Beijing dates and ignores other environments", async () => {
  const dailyAt = Date.parse("2026-09-20T16:10:00Z");
  assert.deepEqual(windowForCron(DAILY_CRON, dailyAt), { kind: "daily", from: "2026-09-20", to: "2026-09-20" });
  const weeklyAt = Date.parse("2026-09-20T16:20:00Z");
  assert.deepEqual(windowForCron(WEEKLY_CRON, weeklyAt), { kind: "weekly", from: "2026-09-14", to: "2026-09-20" });
  assert.equal(windowForCron(WEEKLY_CRON, Date.parse("2026-09-16T16:20:00Z")), null);
  assert.equal(windowForCron("0 0 * * *", dailyAt), null);
  const staging = env();
  assert.deepEqual(await handleScheduled({ cron: DAILY_CRON, scheduledTime: dailyAt }, staging), { id: "daily-2026-09-20", created: true });
  assert.deepEqual(await handleScheduled({ cron: DAILY_CRON, scheduledTime: dailyAt }, staging), { id: "daily-2026-09-20", created: false });
  const optedOut = env({ ENVIRONMENT: "production", ALLOW_PRODUCTION: "off" });
  assert.deepEqual(await handleScheduled({ cron: DAILY_CRON, scheduledTime: dailyAt }, optedOut), { created: false, reason: "not_staging" });
  assert.equal(optedOut.REPORT_WORKFLOW.created.length, 0);
});

test("report contract (#332): step requests and responses keep only status fields", async () => {
  assert.equal(parseStepRequest({ v: 1, environment: "staging", instanceId: "daily-2026-09-20", step: "deliver", kind: "daily", from: "2026-09-20", to: "2026-09-20", content: "正文" }), null);
  assert.equal(parseStepRequest({ v: 1, environment: "preview", instanceId: "daily-2026-09-20", step: "collect", kind: "daily", from: "2026-09-20", to: "2026-09-20" }), null);
  const parsed = parseStepRequest({ v: 1, environment: "staging", instanceId: "daily-2026-09-20", step: "collect", kind: "daily", from: "2026-09-20", to: "2026-09-20" });
  assert.equal(parsed.step, "collect");
  const response = stepResponse({ disposition: "stop", runStatus: "failed", reason: "report_generation_held", text: "原文", channels: { qq: "sent", telegram: "nope" } });
  assert.equal(response.text, undefined);
  assert.deepEqual(response.channels, { qq: "sent" });
});

test("report alert (#332): failure notice is a webhook JSON post; a missing webhook only logs", async (t) => {
  const errors = [];
  const infos = [];
  t.mock.method(console, "error", (entry) => errors.push(entry));
  t.mock.method(console, "log", (entry) => infos.push(entry));
  const params = day;
  const outcome = { disposition: "stop", runStatus: "failed", reason: "report_generation_held", text: "群里的原话" };
  const now = new Date("2026-09-21T00:10:00.000Z");
  const text = alertText(params, outcome);
  assert.match(text, /^\[qqbot staging\] 报告 daily-2026-09-20 未完成：failed report_generation_held$/);
  assert.equal(text.includes("@"), false);
  assert.equal(text.includes("原话"), false);
  const payload = alertPayload(params, outcome, { ENVIRONMENT: "staging" }, now);
  assert.deepEqual(Object.keys(payload), ["type", "env", "ts", "detail", "source"]);
  assert.equal(payload.source, "reports");
  assert.equal(payload.detail, text);

  assert.equal(await sendAlert({ ENVIRONMENT: "staging", TELEGRAM_BOT_TOKEN: "bot-token", TELEGRAM_CHAT_ID: "42" }, params, outcome, () => { throw new Error("called"); }, now), true);
  assert.deepEqual(infos.map((entry) => entry.reason), ["webhook_not_configured"]);
  assert.equal(errors.length, 0);

  const quiet = { disposition: "stop", runStatus: "no_recommendations", reason: "no_public_recommendations" };
  assert.equal(await sendAlert({ ENVIRONMENT: "staging", ALERT_WEBHOOK_URL: "https://alerts.example/hook" }, params, quiet, () => { throw new Error("called"); }, now), true);

  const sent = [];
  const hook = "https://alerts.example/hook";
  const header = "X-Report-Alert";
  const headerValue = "fixture-header";
  const env = {
    ENVIRONMENT: "staging",
    ALERT_WEBHOOK_URL: hook,
    ALERT_WEBHOOK_HEADER: header,
    ALERT_WEBHOOK_HEADER_VALUE: headerValue,
    TELEGRAM_ALERTS: "off",
    TELEGRAM_BOT_TOKEN: "bot-token",
    TELEGRAM_CHAT_ID: "42",
  };
  assert.equal(await sendAlert(env, params, outcome, async (url, init) => {
    sent.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body), redirect: init.redirect });
    return new Response("{}", { status: 200 });
  }, now), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, hook);
  assert.equal(sent[0].method, "POST");
  assert.equal(sent[0].redirect, "manual");
  assert.equal(sent[0].headers[header], headerValue);
  assert.deepEqual(sent[0].body, { type: "report_incomplete", env: "staging", ts: now.toISOString(), detail: text, source: "reports" });
  assert.equal(JSON.stringify(infos).includes(hook), false);
  assert.equal(JSON.stringify(infos).includes(headerValue), false);
  assert.equal(JSON.stringify(errors).includes(headerValue), false);

  const bare = [];
  assert.equal(await sendAlert({ ENVIRONMENT: "staging", ALERT_WEBHOOK_URL: hook }, params, outcome, async (_url, init) => {
    bare.push(Object.keys(init.headers));
    return new Response(null, { status: 204 });
  }, now), true);
  assert.deepEqual(bare[0], ["content-type"]);

  let blocked = 0;
  assert.equal(await sendAlert({ ENVIRONMENT: "staging", ALERT_WEBHOOK_URL: hook, ALERT_WEBHOOK_HEADER: header }, params, outcome, () => { blocked++; return new Response(); }, now), false);
  assert.equal(await sendAlert({ ENVIRONMENT: "staging", ALERT_WEBHOOK_URL: "http://alerts.example/hook" }, params, outcome, () => { blocked++; return new Response(); }, now), false);
  assert.equal(blocked, 0);
  assert.deepEqual(errors.map((entry) => entry.reason).slice(-2), ["auth_rejected", "webhook_url_rejected"]);

  assert.equal(await sendAlert(env, params, outcome, async () => new Response("no", { status: 502 }), now), false);
  assert.equal(errors.at(-1).reason, "webhook_status");
  assert.equal(errors.at(-1).status, 502);
  assert.equal(await sendAlert(env, params, outcome, async () => new Response(null, { status: 302, headers: { location: hook } }), now), false);
  assert.equal(errors.at(-1).reason, "webhook_redirect");
  assert.equal(JSON.stringify(errors).includes(hook), false);
  assert.equal(await sendAlert(env, params, outcome, async (url) => { throw new TypeError(`fetch failed ${url}`); }, now), false);
  assert.equal(errors.at(-1).reason, "TypeError");
  assert.equal(JSON.stringify(errors).includes("alerts.example"), false);

  const both = [];
  assert.equal(await sendAlert({ ...env, TELEGRAM_ALERTS: "on" }, params, outcome, async (url, init) => {
    both.push({ url, body: JSON.parse(init.body) });
    return new Response("{}", { status: 200 });
  }, now), true);
  assert.equal(both.length, 2);
  assert.equal(both[0].body.source, "reports");
  assert.match(both[1].url, /^https:\/\/api\.telegram\.org\/botbot-token\/sendMessage$/);
  assert.equal(both[1].body.text, text);
  assert.equal(both[1].body.chat_id, "42");

  let webhookPosts = 0;
  assert.equal(await sendAlert({ ...env, TELEGRAM_ALERTS: "on" }, params, outcome, async (url) => {
    if (url === hook) webhookPosts++;
    return new Response("no", { status: url === hook ? 200 : 500 });
  }, now), true);
  assert.equal(webhookPosts, 1);
  assert.equal(errors.at(-1).reason, "telegram_status");

  const telegramDown = [];
  assert.equal(await sendAlert({ ENVIRONMENT: "staging", TELEGRAM_ALERTS: "on", TELEGRAM_BOT_TOKEN: "bot-token", TELEGRAM_CHAT_ID: "42" }, params, outcome, async (url) => {
    telegramDown.push(url);
    return new Response("no", { status: 500 });
  }, now), true);
  assert.equal(telegramDown.length, 1);
  assert.equal(errors.at(-1).reason, "telegram_status");
});

test("report contract (#334 第 6 项): cloud steps go through the group Worker binding; retry throws for the platform", async () => {
  const binding = (reply) => {
    const seen = [];
    return { seen, async fetch(url, init) { seen.push({ url, body: JSON.parse(init.body), method: init.method }); return reply(); } };
  };
  const ok = binding(() => new Response(JSON.stringify({ v: 1, disposition: "ok", runStatus: "running", text: "不该留下" })));
  await assert.rejects(() => callCloud({ ENVIRONMENT: "production", ALLOW_PRODUCTION: "off", GROUP_REPORTS: ok }, day, "collect"), (error) => error.code === "not_staging");
  await assert.rejects(() => callCloud({ ENVIRONMENT: "staging" }, day, "collect"), (error) => error.code === "cloud_not_configured");
  assert.equal(ok.seen.length, 0);
  const result = await callCloud({ ENVIRONMENT: "staging", GROUP_REPORTS: ok }, day, "review");
  assert.deepEqual(result, { v: 1, disposition: "ok", runStatus: "running" });
  assert.equal(ok.seen[0].url, "https://group-agent/reports/step");
  assert.equal(ok.seen[0].method, "POST");
  assert.deepEqual(ok.seen[0].body, { v: 1, environment: "staging", instanceId: "daily-2026-09-20", step: "review", ...day });
  const retry = binding(() => new Response(JSON.stringify({ v: 1, disposition: "retry", runStatus: "pending", reason: "source_review_locked" })));
  await assert.rejects(() => callCloud({ ENVIRONMENT: "staging", GROUP_REPORTS: retry }, day, "collect"), (error) => error.code === "source_review_locked");
  const down = binding(() => new Response("{}", { status: 500 }));
  await assert.rejects(() => callCloud({ ENVIRONMENT: "staging", GROUP_REPORTS: down }, day, "deliver"), (error) => error.code === "cloud_status");
  const junk = binding(() => new Response(JSON.stringify({ disposition: "ok" })));
  await assert.rejects(() => callCloud({ ENVIRONMENT: "staging", GROUP_REPORTS: junk }, day, "deliver"), (error) => error.code === "cloud_response");
  const hold = binding(() => new Response(JSON.stringify({ v: 1, disposition: "hold", runStatus: "needs_reconciliation", reason: "target_delivery_unknown", channels: { qq: "unknown", telegram: "skip" } })));
  assert.deepEqual((await callCloud({ ENVIRONMENT: "staging", GROUP_REPORTS: hold }, day, "deliver")).channels, { qq: "unknown", telegram: "skip" });

  // stepCaller always calls the cloud Worker binding GROUP_REPORTS.
  const cloud = binding(() => new Response(JSON.stringify({ v: 1, disposition: "stop", runStatus: "disabled", reason: "cloud_reports_off" })));
  assert.equal((await stepCaller({ ENVIRONMENT: "staging", GROUP_REPORTS: cloud })("collect", day)).reason, "cloud_reports_off");
  assert.equal(cloud.seen.length, 1);
});

test("report worker (#849, #1742): production runs by default and disables only with ALLOW_PRODUCTION=off", async () => {
  const dailyAt = Date.parse("2026-09-20T16:10:00Z");
  const off = env({ ENVIRONMENT: "production", ALLOW_PRODUCTION: "off" });
  assert.equal((await handleFetch(trigger(day), off)).status, 404);
  assert.deepEqual(await handleScheduled({ cron: DAILY_CRON, scheduledTime: dailyAt }, off), { created: false, reason: "not_staging" });
  assert.equal(off.REPORT_WORKFLOW.created.length, 0);

  const on = env({ ENVIRONMENT: "production" });
  assert.deepEqual(await handleScheduled({ cron: DAILY_CRON, scheduledTime: dailyAt }, on), { id: "daily-2026-09-20", created: true });
  assert.deepEqual(await (await handleFetch(trigger(day), on)).json(), { id: "daily-2026-09-20", created: false });
  assert.equal(on.REPORT_WORKFLOW.created.length, 1);

  // The step request names the production environment; the contract accepts staging and production only.
  const seen = [];
  const binding = { async fetch(_url, init) { seen.push(JSON.parse(init.body)); return new Response(JSON.stringify({ v: 1, disposition: "ok", runStatus: "running" })); } };
  await assert.rejects(() => callCloud({ ENVIRONMENT: "production", ALLOW_PRODUCTION: "off", GROUP_REPORTS: binding }, day, "collect"), (error) => error.code === "not_staging");
  assert.equal(seen.length, 0);
  await stepCaller({ ENVIRONMENT: "production", GROUP_REPORTS: binding })("collect", day);
  assert.deepEqual(seen[0], { v: 1, environment: "production", instanceId: "daily-2026-09-20", step: "collect", ...day });
  assert.equal(parseStepRequest(seen[0]).environment, "production");
  assert.equal(parseStepRequest({ ...seen[0], environment: "prod" }), null);
  assert.match(alertText(day, { runStatus: "failed", reason: "cloud_status" }, "production"), /^\[qqbot production\] 报告 daily-2026-09-20 未完成：failed cloud_status$/);
  assert.equal(alertPayload(day, { runStatus: "failed", reason: "cloud_status" }, { ENVIRONMENT: "production" }, new Date(dailyAt)).detail.startsWith("[qqbot production]"), true);
});

test("contract (#944): continue passes through the step response", () => {
  assert.deepEqual(stepResponse({ disposition: "continue", runStatus: "running", reason: "generation_in_progress" }), { v: 1, disposition: "continue", runStatus: "running", reason: "generation_in_progress" });
});

test("contract (#1001): a cloud retry names its reason in the message; a timed-out request is cloud_timeout", async () => {
  const env = (reply) => ({ ENVIRONMENT: "staging", GROUP_REPORTS: { async fetch(_url, init) { return reply(init); } } });
  // Workflows shows only the error message per attempt: it must say why.
  await assert.rejects(() => callCloud(env(() => new Response(JSON.stringify({ v: 1, disposition: "retry", runStatus: "pending", reason: "source_review_error" }))), day, "collect"),
    (error) => error.code === "source_review_error" && error.message === "cloud retry: source_review_error");
  await assert.rejects(() => callCloud(env(() => { throw new DOMException("The operation timed out.", "TimeoutError"); }), day, "collect"),
    (error) => error.code === "cloud_timeout" && error.message === "cloud timeout: collect");
  await assert.rejects(() => callCloud(env(() => { throw new TypeError("network connection lost"); }), day, "generate"),
    (error) => error.code === "cloud_unreachable" && error.message === "cloud unreachable: generate");
  await assert.rejects(() => callCloud(env(() => new Response("{}", { status: 500 })), day, "review"),
    (error) => error.code === "cloud_status" && error.message === "cloud status 500: review");
});

test("report alert (#1001): the notice names the step and the last reason of a step budget", () => {
  assert.equal(alertText(day, { runStatus: "failed", reason: "collect_step_budget", step: "collect", last: "source_review_locked" }, "production"),
    "[qqbot production] 报告 daily-2026-09-20 未完成：failed collect_step_budget（collect，最后一次 source_review_locked）");
  assert.equal(alertText(day, { runStatus: "failed", reason: "cloud_timeout", step: "generate" }, "production"),
    "[qqbot production] 报告 daily-2026-09-20 未完成：failed cloud_timeout（generate）");
  // Only status codes: anything else in the fields is dropped.
  assert.equal(alertText(day, { runStatus: "failed", reason: "cloud_timeout", step: "群里的原话", last: "a b" }, "production"),
    "[qqbot production] 报告 daily-2026-09-20 未完成：failed cloud_timeout");
});

test("report alert (#1080): a raw token becomes Bearer; a custom header is unchanged", async (t) => {
  const token = "synthetic-webhook-token";
  const prefixed = `Bearer ${token}`;
  const logs = [];
  t.mock.method(console, "error", (entry) => logs.push(entry));
  t.mock.method(console, "log", (entry) => logs.push(entry));
  const params = day;
  const outcome = { disposition: "stop", runStatus: "failed", reason: "report_generation_held" };
  const now = new Date("2026-09-21T00:10:00.000Z");
  const base = { ENVIRONMENT: "staging", ALERT_WEBHOOK_URL: "https://alerts.example/hook" };
  const cases = [
    ["raw token", { ALERT_WEBHOOK_TOKEN: token }, "Authorization", `Bearer ${token}`],
    ["already prefixed", { ALERT_WEBHOOK_TOKEN: prefixed }, "Authorization", prefixed],
    ["prefixed any case", { ALERT_WEBHOOK_TOKEN: `bEaReR ${token}` }, "Authorization", `bEaReR ${token}`],
    ["trimmed raw token", { ALERT_WEBHOOK_TOKEN: `  ${token}  ` }, "Authorization", `Bearer ${token}`],
    ["trimmed prefixed token", { ALERT_WEBHOOK_TOKEN: `  ${prefixed}  ` }, "Authorization", prefixed],
    ["custom header", { ALERT_WEBHOOK_HEADER: "X-Report-Alert", ALERT_WEBHOOK_HEADER_VALUE: token }, "X-Report-Alert", token],
    ["custom value keeps spaces", { ALERT_WEBHOOK_HEADER: "X-Report-Alert", ALERT_WEBHOOK_HEADER_VALUE: ` ${token} ` }, "X-Report-Alert", ` ${token} `],
    ["custom wins over token", { ALERT_WEBHOOK_HEADER: "X-Report-Alert", ALERT_WEBHOOK_HEADER_VALUE: token, ALERT_WEBHOOK_TOKEN: `other-${token}` }, "X-Report-Alert", token],
    ["custom authorization raw value", { ALERT_WEBHOOK_HEADER: "Authorization", ALERT_WEBHOOK_HEADER_VALUE: token }, "Authorization", token],
    ["custom authorization already prefixed", { ALERT_WEBHOOK_HEADER: "Authorization", ALERT_WEBHOOK_HEADER_VALUE: prefixed }, "Authorization", prefixed],
    ["no token", {}, undefined, undefined],
    ["blank token", { ALERT_WEBHOOK_TOKEN: "   " }, undefined, undefined],
  ];
  for (const [name, over, header, value] of cases) {
    const calls = [];
    assert.equal(await sendAlert({ ...base, ...over }, params, outcome, async (_url, init) => {
      calls.push(init.headers);
      return new Response(null, { status: 204 });
    }, now), true, name);
    assert.equal(calls.length, 1, name);
    assert.equal(calls[0]["content-type"], "application/json", name);
    assert.equal(calls[0].Authorization, header === "Authorization" ? value : undefined, name);
    if (header && header !== "Authorization") assert.equal(calls[0][header], value, name);
  }
  for (const [name, over] of [
    ["token line break", { ALERT_WEBHOOK_TOKEN: `${token}\nextra` }],
    ["half header plus token", { ALERT_WEBHOOK_HEADER: "X-Report-Alert", ALERT_WEBHOOK_TOKEN: token }],
  ]) {
    let called = 0;
    assert.equal(await sendAlert({ ...base, ...over }, params, outcome, async () => { called++; return new Response(); }, now), false, name);
    assert.equal(called, 0, name);
    assert.equal(logs.at(-1).reason, "auth_rejected", name);
  }
  assert.equal(JSON.stringify(logs).includes(token), false);
});

function groupBinding(reply = { status: "ok", week: "2026-09-14", topics: 3 }, status = 200) {
  const calls = [];
  return {
    calls,
    async fetch(url, init) {
      calls.push({ url, body: JSON.parse(init.body), method: init.method });
      return new Response(JSON.stringify(reply), { status });
    },
  };
}

test("report worker (#1201): Monday cron asks the group Worker for last week's leaderboard, window only", async () => {
  const GROUP_REPORTS = groupBinding();
  const staging = env({ GROUP_REPORTS });
  const weeklyAt = Date.parse("2026-09-20T16:20:00Z");
  assert.deepEqual(await handleScheduledKnowledgeGap({ cron: WEEKLY_CRON, scheduledTime: weeklyAt }, staging), { ran: true, reason: "ok" });
  assert.deepEqual(GROUP_REPORTS.calls.map((c) => [c.url, c.method, c.body]), [["https://group-agent/knowledge-gaps/run", "POST", { from: "2026-09-14", to: "2026-09-20" }]]);
  // Not a Monday, the daily cron, an unknown environment: nothing is requested.
  assert.equal((await handleScheduledKnowledgeGap({ cron: WEEKLY_CRON, scheduledTime: Date.parse("2026-09-16T16:20:00Z") }, staging)).ran, false);
  assert.equal((await handleScheduledKnowledgeGap({ cron: DAILY_CRON, scheduledTime: Date.parse("2026-09-20T16:10:00Z") }, staging)).ran, false);
  assert.equal((await handleScheduledKnowledgeGap({ cron: WEEKLY_CRON, scheduledTime: weeklyAt }, env({ ENVIRONMENT: "production", ALLOW_PRODUCTION: "off", GROUP_REPORTS }))).reason, "not_staging");
  assert.equal(GROUP_REPORTS.calls.length, 1);
});

test("report worker (#1201): a failing or disabled group Worker never throws into the weekly report", async () => {
  const weeklyAt = Date.parse("2026-09-20T16:20:00Z");
  const logs = [];
  const down = { async fetch() { throw new Error("boom with 123456789"); } };
  assert.deepEqual(await runKnowledgeGap(env({ GROUP_REPORTS: down }), { from: "2026-09-14", to: "2026-09-20" }, (line) => logs.push(line)), { ran: false, reason: "failed" });
  assert.ok(logs.length === 1 && !logs[0].includes("123456789"), "the log carries a reason class only");
  assert.deepEqual(await runKnowledgeGap(env({ GROUP_REPORTS: groupBinding({ error: "x" }, 500) }), { from: "2026-09-14", to: "2026-09-20" }, () => {}), { ran: false, reason: "failed" });
  assert.deepEqual(await runKnowledgeGap(env({ GROUP_REPORTS: groupBinding({ status: "disabled" }) }), { from: "2026-09-14", to: "2026-09-20" }), { ran: false, reason: "disabled" });
  assert.deepEqual(await handleScheduledKnowledgeGap({ cron: WEEKLY_CRON, scheduledTime: weeklyAt }, env()), { ran: false, reason: "not_configured" });
});

test("report worker (#1201): manual /knowledge-gaps is keyed, gated by ALLOW_PRODUCTION and takes one weekly window", async () => {
  const request = (body, key = KEY) => new Request("https://reports.example/knowledge-gaps", {
    method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const week = { kind: "weekly", from: "2026-09-14", to: "2026-09-20" };
  const GROUP_REPORTS = groupBinding();
  const staging = env({ GROUP_REPORTS });
  assert.equal((await handleFetch(request(week), env({ ENVIRONMENT: "production", ALLOW_PRODUCTION: "off", GROUP_REPORTS }))).status, 404);
  assert.equal((await handleFetch(request(week, "wrong"), staging)).status, 401);
  assert.equal((await handleFetch(request(day), staging)).status, 400);
  assert.equal((await handleFetch(request({ ...week, text: "原话" }), staging)).status, 400);
  assert.equal(GROUP_REPORTS.calls.length, 0);
  const ok = await handleFetch(request(week), staging);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ran: true, reason: "ok" });
  assert.equal(staging.REPORT_WORKFLOW.created.length, 0, "no report instance is created by the leaderboard route");
});
