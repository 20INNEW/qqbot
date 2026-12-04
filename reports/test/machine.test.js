import test from "node:test";
import assert from "node:assert/strict";
import { MAX_COLLECT_STEPS, MAX_GENERATE_STEPS, MAX_REVIEW_STEPS, maySendChannel, runReportInstance, stepOptions, instanceId } from "../lib/machine.js";

const day = { kind: "daily", from: "2026-09-19", to: "2026-09-19" };
const reportId = "a".repeat(64);
const ready = {
  collect: { status: "ok" },
  generate: { reportId, digest: true },
  review: { status: "ok", public: true },
  archive: { due: true },
};

function memoryStep() {
  const saved = new Map();
  const entered = [];
  return {
    saved,
    entered,
    async do(name, options, fn) {
      if (saved.has(name)) return structuredClone(saved.get(name));
      const started = `${name}:started`;
      if (saved.has(started) && (options?.retries?.limit ?? 0) === 0) {
        return { disposition: "hold", runStatus: "needs_reconciliation", reason: "target_delivery_unknown" };
      }
      saved.set(started, true);
      const attempts = (options?.retries?.limit ?? 0) + 1;
      let error;
      for (let i = 0; i < attempts; i++) {
        entered.push(name);
        try {
          const value = await fn();
          saved.set(name, structuredClone(value));
          return structuredClone(value);
        } catch (caught) { error = caught; }
      }
      throw error;
    },
  };
}

async function run(row, step = memoryStep(), extra = {}) {
  const alerts = [];
  const outcome = await runReportInstance({ ...day, ...row.params }, step, {
    environment: "staging",
    async call(name) {
      if (extra.call) return extra.call(name);
      const body = row[name] ?? ready[name];
      if (!body) throw new Error(`unexpected ${name}`);
      return body;
    },
    alert: async (_params, outcome) => { alerts.push(outcome.reason); },
    ...extra.deps,
  });
  return { outcome, alerts, step };
}

test("workflow steps (#332): #86 outcomes land on the same statuses, and only the steps up to that outcome run", async () => {
  const rows = [
    { name: "source review locked", collect: { status: "locked" }, status: "pending", reason: "source_review_locked", calls: ["collect"] },
    { name: "source review disabled", collect: { status: "disabled" }, status: "disabled", reason: "source_review_disabled", calls: ["collect"], alert: true },
    { name: "transient generation failure", generate: { failure: { retryable: true } }, status: "pending", reason: "report_generation_retryable", calls: ["collect", "generate"] },
    { name: "held generation failure", generate: { failure: { retryable: false } }, status: "failed", reason: "report_generation_held", calls: ["collect", "generate"], alert: true },
    { name: "nothing to recommend", generate: { reportId: null }, status: "no_recommendations", reason: "no_public_recommendations", calls: ["collect", "generate"] },
    { name: "manual-review report", generate: { reportId, manualReview: true, digest: true }, status: "not_public", reason: "historical_not_delivered", calls: ["collect", "generate"], alert: true },
    { name: "report review locked", review: { status: "locked" }, status: "pending", reason: "report_review_locked", calls: ["collect", "generate", "review"] },
    { name: "report review disabled", review: { status: "disabled" }, status: "disabled", reason: "report_review_disabled", calls: ["collect", "generate", "review"], alert: true },
    { name: "report not public", review: { status: "ok", public: false }, status: "not_public", reason: "report_not_public", calls: ["collect", "generate", "review"], alert: true },
    { name: "before the posting time", archive: { due: false, sendAt: "2026-09-20T00:30:00.000Z" }, status: "pending", reason: "awaiting_send_time", calls: ["collect", "generate", "review", "archive"] },
    { name: "both channels ACK", deliver: { channels: { qq: "sent", telegram: "sent" } }, status: "sent", calls: ["collect", "generate", "review", "archive", "deliver"] },
    { name: "one channel definitely failed", deliver: { channels: { qq: "sent", telegram: "failed" } }, status: "pending", reason: "target_delivery_failed", calls: ["collect", "generate", "review", "archive", "deliver"] },
    { name: "one channel ACK unknown", deliver: { channels: { qq: "unknown", telegram: "sent" } }, status: "needs_reconciliation", reason: "target_delivery_unknown", calls: ["collect", "generate", "review", "archive", "deliver"], alert: true },
    { name: "retry budget spent", params: { status: "pending", attempts: 10 }, status: "failed", reason: "retry_budget_exhausted", calls: [], alert: true },
    { name: "finished window rerun", params: { status: "sent" }, status: "sent", calls: [], skipped: true },
  ];
  for (const row of rows) {
    const step = memoryStep();
    const { outcome, alerts } = await run(row, step);
    assert.equal(outcome.runStatus, row.status, row.name);
    if (row.reason) assert.equal(outcome.reason, row.reason, row.name);
    assert.deepEqual(step.entered.filter((name) => name !== "alert"), row.calls, row.name);
    assert.equal(alerts.length, row.alert ? 1 : 0, row.name);
    assert.equal(!!outcome.skipped, !!row.skipped, row.name);
  }
});

test("workflow steps (#332): delivery is not retried, and a second run does not send again", async () => {
  assert.equal(stepOptions("deliver").retries.limit, 0);
  assert.ok(stepOptions("collect").retries.limit > 0);
  const step = memoryStep();
  let sends = 0;
  const evidence = {
    qq: { journal: "none", ledger: "none" },
    telegram: { journal: "none", ledger: "none" },
  };
  const deps = {
    environment: "staging",
    async call(name) {
      if (name !== "deliver") return ready[name];
      const channels = {};
      for (const channel of ["qq", "telegram"]) {
        if (!maySendChannel(evidence[channel].journal, evidence[channel].ledger)) {
          channels[channel] = evidence[channel].journal === "sent" || evidence[channel].ledger === "sent" ? "skip" : "hold";
          continue;
        }
        sends++;
        evidence[channel] = { journal: "sent", ledger: "sent" };
        channels[channel] = "sent";
      }
      return { channels };
    },
  };
  const first = await runReportInstance(day, step, deps);
  assert.equal(first.runStatus, "sent");
  assert.equal(sends, 2);
  const second = await runReportInstance(day, step, deps);
  assert.equal(second.runStatus, "sent");
  assert.equal(sends, 2, "replaying the instance must not send");
  assert.equal(step.entered.filter((name) => name === "deliver").length, 1);
});

test("workflow steps (#332): a delivery attempt that throws is not run again", async () => {
  const step = memoryStep();
  let sends = 0;
  const deps = {
    environment: "staging",
    async call(name) {
      if (name !== "deliver") return ready[name];
      sends++;
      throw Object.assign(new Error("connection closed"), { code: "origin_unreachable" });
    },
  };
  await assert.rejects(() => runReportInstance(day, step, deps), (error) => error.code === "origin_unreachable");
  assert.equal(sends, 1);
  const again = await runReportInstance(day, step, deps);
  assert.equal(again.runStatus, "needs_reconciliation");
  assert.equal(again.reason, "target_delivery_unknown");
  assert.equal(sends, 1);
});

test("workflow steps (#332): waiting for send time sleeps, then delivers; without a sleeper it does not deliver", async () => {
  const sendAt = "2026-09-20T00:30:00.000Z";
  const waiting = { ...ready, archive: { due: false, sendAt } };
  const quiet = memoryStep();
  const stopped = await run({ archive: waiting.archive }, quiet);
  assert.equal(stopped.outcome.reason, "awaiting_send_time");
  assert.equal(quiet.entered.includes("deliver"), false);
  const step = memoryStep();
  // Like the platform (#954): a Date or epoch milliseconds, anything else is a TypeError.
  step.sleepUntil = async (_name, when) => {
    if (!(when instanceof Date || typeof when === "number") || !Number.isFinite(new Date(when).getTime())) throw new TypeError("The value cannot be converted because it is not a valid Date.");
    step.entered.push(`sleep:${new Date(when).toISOString()}`);
  };
  let delivered = 0;
  await runReportInstance(day, step, {
    environment: "staging",
    async call(name) {
      if (name === "deliver") { delivered++; return { channels: { qq: "sent", telegram: "sent" } }; }
      return waiting[name];
    },
  });
  assert.equal(delivered, 1);
  assert.ok(step.entered.includes(`sleep:${sendAt}`));
});

test("workflow steps (#332): an unsent alert is retried without running delivery again", async () => {
  const step = memoryStep();
  let alerts = 0;
  const outcome = await runReportInstance(day, step, {
    environment: "staging",
    async call(name) {
      if (name === "deliver") return { channels: { qq: "unknown", telegram: "sent" } };
      return ready[name];
    },
    alert: async () => { alerts++; return false; },
  });
  assert.equal(outcome.runStatus, "needs_reconciliation");
  assert.equal(alerts, stepOptions("alert").retries.limit + 1);
  assert.equal(step.entered.filter((name) => name === "deliver").length, 1);
});

test("workflow steps (#332): a non-staging environment does not call steps", async () => {
  const step = memoryStep();
  await assert.rejects(() => runReportInstance(day, step, { environment: "production", async call() { throw new Error("called"); } }), (error) => error.code === "not_staging");
  assert.equal(step.entered.length, 0);
});

test("workflow steps (#332): instance id is the window key", () => {
  assert.equal(instanceId("daily", "2026-09-19", "2026-09-19"), "daily-2026-09-19");
  assert.equal(instanceId("weekly", "2026-09-14", "2026-09-20"), "weekly-2026-09-14-2026-09-20");
  assert.throws(() => instanceId("daily", "2026-09-01", "2026-09-02"), (error) => error.code === "invalid_window");
  assert.throws(() => instanceId("weekly", "2026-09-01", "2026-09-02"), (error) => error.code === "invalid_window");
});

test("workflow steps (#332): a channel is sent again only when journal and ledger both prove it was not sent", () => {
  const journals = ["none", "sending", "sent", "failed_due", "unknown", "corrupt", "mismatch"];
  const ledgers = ["none", "sending", "sent", "failed", "unknown", "corrupt"];
  const mayRetry = (journal, ledger) => (ledger === "none" || ledger === "failed") &&
    (journal === "none" || journal === "failed_due" || (ledger === "failed" && (journal === "sending" || journal === "unknown")));
  for (const journal of journals) for (const ledger of ledgers) {
    assert.equal(maySendChannel(journal, ledger), mayRetry(journal, ledger), `${journal}/${ledger}`);
    if (journal === "sent" || ledger === "sent") assert.equal(maySendChannel(journal, ledger), false);
  }
});

test("workflow steps (#334 第 6 项): interpreted step responses (origin, group Worker) pass through unchanged", async () => {
  const responses = {
    collect: { v: 1, disposition: "ok", runStatus: "running" },
    generate: { v: 1, disposition: "ok", runStatus: "running" },
    review: { v: 1, disposition: "ok", runStatus: "running" },
    archive: { v: 1, disposition: "ok", runStatus: "running" },
    deliver: { v: 1, disposition: "ok", runStatus: "sent", channels: { qq: "sent", telegram: "skip" } },
  };
  const { outcome } = await run({}, memoryStep(), { call: (name) => responses[name] });
  assert.deepEqual(outcome, { disposition: "ok", runStatus: "sent", channels: { qq: "sent", telegram: "skip" } });
  const off = await run({}, memoryStep(), { call: () => ({ v: 1, disposition: "stop", runStatus: "disabled", reason: "cloud_reports_off" }) });
  assert.deepEqual(off.outcome, { disposition: "stop", runStatus: "disabled", reason: "cloud_reports_off" });
  assert.deepEqual(off.step.entered.filter((name) => name !== "alert"), ["collect"]);
  const waiting = { ...responses, archive: { v: 1, disposition: "wait", runStatus: "pending", reason: "awaiting_send_time", sendAt: "2026-09-20T00:30:00.000Z" } };
  const slept = [];
  const step = Object.assign(memoryStep(), { async sleepUntil(name, when) { slept.push(when); } });
  const sent = await run({}, step, { call: (name) => waiting[name] });
  assert.ok(slept.length === 1 && slept[0] instanceof Date, "a Date, as Workflows requires (#954)");
  assert.equal(slept[0].toISOString(), "2026-09-20T00:30:00.000Z");
  assert.equal(sent.outcome.runStatus, "sent");
  await assert.rejects(() => run({}, memoryStep(), { call: () => ({ v: 1, disposition: "ok", runStatus: "unheard_of" }) }), /illegal report run transition/);
});

test("workflow steps (#849): production calls steps only when the Worker passes production: true", async () => {
  const step = memoryStep();
  await assert.rejects(() => runReportInstance(day, step, { environment: "production", production: false, async call() { throw new Error("called"); } }), (error) => error.code === "not_staging");
  await assert.rejects(() => runReportInstance(day, step, { environment: "unknown", production: true, async call() { throw new Error("called"); } }), (error) => error.code === "not_staging");
  assert.equal(step.entered.length, 0);
  const calls = [];
  const { outcome } = await run({}, memoryStep(), { call: (name) => { calls.push(name); return { v: 1, disposition: "stop", runStatus: "disabled", reason: "cloud_reports_off" }; }, deps: { environment: "production", production: true } });
  assert.deepEqual(calls, ["collect"]);
  assert.equal(outcome.reason, "cloud_reports_off");
});

test("workflow steps (#944): generate may continue in another step; each part is its own step, bounded", async () => {
  const parts = [{ disposition: "continue", runStatus: "running", reason: "generation_in_progress" }, { disposition: "continue", runStatus: "running", reason: "generation_in_progress" }, ready.generate];
  const sent = { ...ready, deliver: { channels: { qq: "sent", telegram: "sent" } } };
  let n = 0;
  const done = await run({}, memoryStep(), { call: (name) => name === "generate" ? parts[n++] : sent[name] });
  assert.equal(done.outcome.runStatus, "sent");
  assert.deepEqual(done.step.entered, ["collect", "generate", "generate-2", "generate-3", "review", "archive", "deliver"]);
  const endless = await run({}, memoryStep(), { call: (name) => name === "generate" ? parts[0] : ready[name] });
  assert.deepEqual(endless.outcome, { disposition: "stop", runStatus: "failed", reason: "generation_step_budget", step: "generate", last: "generation_in_progress" });
  assert.equal(endless.step.entered.filter(name => name.startsWith("generate")).length, MAX_GENERATE_STEPS);
  assert.ok(!endless.step.entered.includes("review"));
  // #1040: a part that made progress before a retryable failure is followed by a new part, not a retry of itself.
  const progress = [{ v: 1, disposition: "continue", runStatus: "running", reason: "generation_retry_after_progress" }, ready.generate];
  let p = 0;
  const resumed = await run({}, memoryStep(), { call: (name) => name === "generate" ? progress[p++] : sent[name] });
  assert.equal(resumed.outcome.runStatus, "sent");
  assert.deepEqual(resumed.step.entered.filter(name => name.startsWith("generate")), ["generate", "generate-2"]);
});

test("workflow steps (#954): an invalid send time does not sleep and does not deliver", async () => {
  const step = memoryStep();
  step.sleepUntil = async () => { throw new Error("must not sleep"); };
  const waiting = { ...ready, archive: { due: false, sendAt: "not a time" } };
  const done = await run({ archive: waiting.archive }, step);
  assert.equal(done.outcome.reason, "awaiting_send_time");
  assert.equal(step.entered.includes("deliver"), false);
});

test("workflow steps (#1001): collect and review continue in parts with a sleep between; each part is short and bounded", async () => {
  const locked = { v: 1, disposition: "continue", runStatus: "running", reason: "source_review_locked" };
  const partial = { v: 1, disposition: "continue", runStatus: "running", reason: "source_review_partial" };
  const reviewLocked = { v: 1, disposition: "continue", runStatus: "running", reason: "report_review_locked" };
  const sent = { ...ready, deliver: { channels: { qq: "sent", telegram: "sent" } } };
  const collects = [locked, partial, ready.collect], reviews = [reviewLocked, ready.review];
  let c = 0, r = 0;
  const slept = [];
  const step = Object.assign(memoryStep(), { async sleep(name, duration) { slept.push(`${name}:${duration}`); } });
  const done = await run({}, step, { call: (name) => name === "collect" ? collects[c++] : name === "review" ? reviews[r++] : sent[name] });
  assert.equal(done.outcome.runStatus, "sent");
  assert.deepEqual(done.step.entered, ["collect", "collect-2", "collect-3", "generate", "review", "review-2", "archive", "deliver"]);
  assert.deepEqual(slept, ["collect-wait-1:1 minute", "collect-wait-2:1 minute", "review-wait-1:1 minute"]);
  assert.equal(done.alerts.length, 0);

  // Never done: stops after the part budget, and the alert says which step and why its last part continued.
  const endless = await run({}, Object.assign(memoryStep(), { async sleep() {} }), { call: (name) => name === "collect" ? locked : ready[name] });
  assert.deepEqual(endless.outcome, { disposition: "stop", runStatus: "failed", reason: "collect_step_budget", step: "collect", last: "source_review_locked" });
  assert.equal(endless.step.entered.filter((name) => name.startsWith("collect")).length, MAX_COLLECT_STEPS);
  assert.ok(!endless.step.entered.includes("generate"));
  assert.deepEqual(endless.alerts, ["collect_step_budget"]);
  const reviewEndless = await run({}, Object.assign(memoryStep(), { async sleep() {} }), { call: (name) => name === "review" ? reviewLocked : ready[name] });
  assert.deepEqual(reviewEndless.outcome, { disposition: "stop", runStatus: "failed", reason: "review_step_budget", step: "review", last: "report_review_locked" });
  assert.equal(reviewEndless.step.entered.filter((name) => name.startsWith("review")).length, MAX_REVIEW_STEPS);
  // The generate budget names its last reason too.
  const gen = await run({}, memoryStep(), { call: (name) => name === "generate" ? { v: 1, disposition: "continue", runStatus: "running", reason: "generation_in_progress" } : ready[name] });
  assert.deepEqual(gen.outcome, { disposition: "stop", runStatus: "failed", reason: "generation_step_budget", step: "generate", last: "generation_in_progress" });
});

test("workflow steps (#1001): a step that keeps failing ends the instance with the step and the reason in the alert", async () => {
  const outcomes = [];
  await assert.rejects(() => runReportInstance(day, memoryStep(), {
    environment: "staging",
    async call(name) {
      if (name === "collect") throw Object.assign(new Error("cloud retry: source_review_error"), { code: "source_review_error" });
      return ready[name];
    },
    alert: async (_params, outcome) => { outcomes.push(outcome); },
  }), (error) => error.code === "source_review_error");
  assert.deepEqual(outcomes, [{ disposition: "stop", runStatus: "failed", reason: "source_review_error", step: "collect" }]);
});
