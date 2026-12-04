// 日报 / 周报 Workflow 的步骤机（#332）。
// 平台把每一步的返回值持久化。投递步骤的重试上限是 0：抛错不会再进一次回调。
// 回调本身仍要先看 journal 和发送账本（maySendChannel，与 test/report-state-machine.ts 的矩阵一致），
// 因为平台在回调返回之前崩溃时，恢复后仍可能再进一次。确认已发送或结果不明都不发送。
// 这里没有群号、正文或账号。源站分钟循环仍负责可重试失败的续跑。

export const STEPS = ["collect", "generate", "review", "archive", "deliver"];

/**
 * #849, #1742：生产默认启用；只在控制台设了 ALLOW_PRODUCTION=off 时停用。
 */
export function productionAllowed(env) {
  return env?.ENVIRONMENT === "production" && env?.ALLOW_PRODUCTION !== "off";
}

/** staging，或放行了的生产。 */
export function reportsActive(env) {
  return env?.ENVIRONMENT === "staging" || productionAllowed(env);
}
export const TERMINAL_RUN_STATUSES = ["sent", "no_recommendations", "not_public", "disabled", "failed"];
/** 与 src/dashboard/report-run-state.ts 的 scheduler 表一致。test/report-workflow.ts 会对照两边。 */
export const SCHEDULER_TRANSITIONS = {
  pending: ["running", "failed"],
  running: ["running", "pending", "sent", "no_recommendations", "not_public", "disabled", "failed", "needs_reconciliation"],
  needs_reconciliation: ["running", "failed"],
};
const RETRY_REVIEW = new Set(["locked", "error", "partial", "running"]);
/**
 * Parts of one generation (#944): about 10 minutes each. #1040: a week of production messages gets a coverage deadline
 * of up to six hours (src/dashboard/report-coverage-core.ts COVERAGE_MAX_DEADLINE_MS), so 48 parts leave room for it
 * plus each part's start-up; test/report-workflow.ts checks the two together. A part that made progress before a
 * retryable failure answers continue, so a part's retries are spent only by requests that got nowhere.
 */
export const MAX_GENERATE_STEPS = 48;
/**
 * #1001: the source review (collect) and the report review run in short parts too. A part that cannot finish (the
 * review lease is held by the minute review job, the review budget ran out) answers continue; the instance sleeps
 * PART_WAIT (sleeps are not steps and cost nothing) and starts the next part as its own step. 40 parts of collect are
 * at least 40 minutes of waiting plus up to 40 review budgets, far more than a day's source review needs.
 */
export const MAX_COLLECT_STEPS = 40;
export const MAX_REVIEW_STEPS = 20;
export const PART_WAIT = "1 minute";
const DAY = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function assertSchedulerTransition(from, to) {
  if (from === to) return;
  if (!(SCHEDULER_TRANSITIONS[from] ?? []).includes(to)) {
    const error = new Error(`illegal report run transition ${from} -> ${to} (scheduler)`);
    error.name = "IllegalRunTransition";
    throw error;
  }
}

export function stepOptions(step) {
  if (step === "deliver") return { retries: { limit: 0, delay: "0 seconds", backoff: "constant" }, timeout: "30 minutes" };
  if (step === "alert") return { retries: { limit: 3, delay: "1 minute", backoff: "exponential" }, timeout: "1 minute" };
  if (!STEPS.includes(step)) throw new Error("unknown report step");
  return { retries: { limit: 3, delay: "1 minute", backoff: "exponential" }, timeout: "30 minutes" };
}

export function instanceId(kind, from, to) {
  if ((kind !== "daily" && kind !== "weekly") || !DATE.test(from) || !DATE.test(to) || from > to) throw invalidWindow();
  if (kind === "daily" && from !== to) throw invalidWindow();
  if (kind === "weekly" && Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) !== 6 * DAY) throw invalidWindow();
  return kind === "daily" ? `daily-${to}` : `weekly-${from}-${to}`;
}

function invalidWindow() {
  return Object.assign(new Error("invalid report window"), { code: "invalid_window" });
}

/** journal × ledger。只有确定没发出去才返回 true。sent / sending / unknown / corrupt / mismatch 都是 false。 */
export function maySendChannel(journal, ledger) {
  return (ledger === "none" || ledger === "failed") &&
    (journal === "none" || journal === "failed_due" || (ledger === "failed" && (journal === "sending" || journal === "unknown")));
}

export function shouldAlert(outcome) {
  if (!outcome || outcome.skipped) return false;
  if (outcome.runStatus === "no_recommendations") return false;
  return outcome.disposition === "stop" || outcome.disposition === "hold";
}

export function reasonCode(error) {
  const code = error?.code;
  return typeof code === "string" && /^[a-z0-9_]+$/.test(code) ? code.slice(0, 80) : "pipeline_failed";
}

function safeReason(value, fallback) {
  return typeof value === "string" && /^[a-z0-9_]+$/.test(value) ? value : fallback;
}

function check(fields) {
  const outcome = {};
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) outcome[key] = value;
  assertSchedulerTransition("running", outcome.runStatus);
  return outcome;
}

export function interpretCollect(body) {
  const status = body?.status;
  if (status === "ok") return check({ disposition: "ok", runStatus: "running" });
  if (RETRY_REVIEW.has(status)) return check({ disposition: "retry", runStatus: "pending", reason: `source_review_${status}` });
  return check({ disposition: "stop", runStatus: "disabled", reason: `source_review_${safeReason(status, "unknown")}` });
}

export function interpretGenerate(body) {
  if (body?.failure) {
    return body.failure.retryable
      ? check({ disposition: "retry", runStatus: "pending", reason: "report_generation_retryable" })
      : check({ disposition: "stop", runStatus: "failed", reason: "report_generation_held" });
  }
  if (!body?.reportId) return check({ disposition: "stop", runStatus: "no_recommendations", reason: "no_public_recommendations" });
  if (body.manualReview || body.digest === false) return check({ disposition: "stop", runStatus: "not_public", reason: "historical_not_delivered" });
  return check({ disposition: "ok", runStatus: "running" });
}

export function interpretReview(body) {
  const status = body?.status;
  if (RETRY_REVIEW.has(status)) return check({ disposition: "retry", runStatus: "pending", reason: `report_review_${status}` });
  if (status !== "ok") return check({ disposition: "stop", runStatus: "disabled", reason: `report_review_${safeReason(status, "unknown")}` });
  if (!body?.public) return check({ disposition: "stop", runStatus: "not_public", reason: safeReason(body?.reason, "report_not_public") });
  return check({ disposition: "ok", runStatus: "running" });
}

export function interpretArchive(body) {
  if (body?.due === false) return check({ disposition: "wait", runStatus: "pending", reason: "awaiting_send_time", sendAt: typeof body.sendAt === "string" ? body.sendAt : undefined });
  return check({ disposition: "ok", runStatus: "running" });
}

export function interpretDeliver(body) {
  if (body?.notPublic) return check({ disposition: "stop", runStatus: "not_public", reason: "publication_withdrawn_before_send" });
  const channels = { qq: body?.channels?.qq ?? "failed", telegram: body?.channels?.telegram ?? "failed" };
  const states = [channels.qq, channels.telegram];
  if (states.some((state) => state === "unknown" || state === "sending" || state === "hold")) {
    return check({ disposition: "hold", runStatus: "needs_reconciliation", reason: "target_delivery_unknown", channels });
  }
  if (states.every((state) => state === "sent" || state === "skip")) return check({ disposition: "ok", runStatus: "sent", channels });
  return check({ disposition: "retry", runStatus: "pending", reason: "target_delivery_failed", channels });
}

/**
 * 步骤调用的返回值。源站和群 Worker（#334 第 6 项）回的是 contract.js stepResponse 已经判过的结果
 * （disposition 和 runStatus），原样留下，只再查一次状态转移；测试和旧调用方回的是原始状态（status 等），交给 interpret。
 */
export function outcomeOf(body, interpret) {
  if (body && typeof body.disposition === "string" && typeof body.runStatus === "string") {
    return check({ disposition: body.disposition, runStatus: body.runStatus, reason: body.reason, sendAt: body.sendAt, channels: body.channels });
  }
  return interpret(body);
}

export function receiptsFromCapture(capture, result) {
  const steps = {};
  if (capture?.collectStatus !== undefined) steps.collect = interpretCollect({ status: capture.collectStatus });
  if (capture?.generate) {
    steps.generate = capture.generate.error
      ? interpretGenerate({ failure: { retryable: !!capture.generate.retryable } })
      : interpretGenerate({ reportId: capture.generate.reportId ?? null, manualReview: !!capture.generate.manualReview, digest: capture.generate.digest !== false });
  }
  const generateStopped = steps.generate && steps.generate.disposition !== "ok";
  if (!generateStopped && capture?.reviewStatus !== undefined) {
    const notPublic = result?.status === "not_public" && !["historical_not_delivered", "publication_withdrawn_before_send"].includes(result.reason);
    steps.review = interpretReview({
      status: capture.reviewStatus,
      public: capture.reviewStatus === "ok" ? !notPublic : false,
      reason: notPublic ? result.reason : undefined,
    });
  }
  const reviewStopped = steps.review && steps.review.disposition !== "ok";
  const delivered = capture?.deliver || result?.status === "sent" || ["target_delivery_failed", "target_delivery_unknown", "publication_withdrawn_before_send"].includes(result?.reason);
  if (!generateStopped && !reviewStopped && steps.review?.disposition === "ok") {
    if (result?.status === "delivery_scheduled" || result?.reason === "awaiting_send_time") steps.archive = interpretArchive({ due: false, sendAt: result.deliverAfter });
    else if (delivered) steps.archive = interpretArchive({ due: true });
  }
  if (steps.archive?.disposition === "ok") {
    if (result?.reason === "publication_withdrawn_before_send") steps.deliver = interpretDeliver({ notPublic: true });
    else if (capture?.channels) steps.deliver = interpretDeliver({ channels: capture.channels });
  }
  return steps;
}

async function alertOnce(step, deps, params, outcome) {
  if (!deps.alert || !shouldAlert(outcome)) return;
  // 告警失败只重试这一步。报告结果已经持久化，不能因为通知失败把投递再跑一遍。
  try {
    await step.do("alert", stepOptions("alert"), async () => {
      const sent = await deps.alert(params, outcome);
      if (sent === false) throw Object.assign(new Error("alert unsent"), { code: "alert_unsent" });
      return { alerted: true };
    });
  } catch (error) {
    console.error({ event: "alert_unsent", reason: reasonCode(error), rule: "report_workflow" });
  }
}

/**
 * One step that may answer continue: parts named `name`, `name-2`, ... each its own step with its own retries. With
 * `wait`, the instance sleeps between parts. Past `max` parts: failed, with the last part's reason (#1001).
 */
async function inParts(step, name, max, budgetReason, wait, run, at) {
  let outcome;
  for (let part = 1; ; part++) {
    if (part > max) {
      return { disposition: "stop", runStatus: "failed", reason: budgetReason, step: name, ...(outcome?.reason ? { last: outcome.reason } : {}) };
    }
    at.step = name;
    outcome = await step.do(part === 1 ? name : `${name}-${part}`, stepOptions(name), run);
    if (outcome.disposition !== "continue") return outcome;
    console.log({ event: "report_step_continue", step: name, part, reason: outcome.reason ?? "continue" });
    if (wait && typeof step.sleep === "function") await step.sleep(`${name}-wait-${part}`, PART_WAIT);
  }
}

async function drive(params, step, deps, at) {
  if (TERMINAL_RUN_STATUSES.includes(params.status)) return { disposition: "stop", runStatus: params.status, reason: params.reason, skipped: true };
  if (params.status === "needs_reconciliation" && !params.forceDue) {
    return { disposition: "hold", runStatus: "needs_reconciliation", reason: params.reason || "target_delivery_unknown", skipped: true };
  }
  const from = params.status || "pending";
  if ((params.attempts ?? 0) >= 10 || params.expired) {
    assertSchedulerTransition(from, "failed");
    return { disposition: "stop", runStatus: "failed", reason: "retry_budget_exhausted" };
  }
  assertSchedulerTransition(from, "running");
  // #1001: the group Worker answers continue instead of waiting inside one long request for the review lease or
  // the rest of the review; the instance sleeps and asks again in a new step.
  const collect = await inParts(step, "collect", MAX_COLLECT_STEPS, "collect_step_budget", true, async () => outcomeOf(await deps.call("collect", params), interpretCollect), at);
  if (collect.disposition !== "ok") return collect;
  // #944: the group Worker answers continue when a long generation needs another request. Each part is its own step
  // (generate, generate-2, ...), so a part is never cut off by the step's limits and a retry repeats only that part.
  const generate = await inParts(step, "generate", MAX_GENERATE_STEPS, "generation_step_budget", false, async () => outcomeOf(await deps.call("generate", params), interpretGenerate), at);
  if (generate.disposition !== "ok") return generate;
  const review = await inParts(step, "review", MAX_REVIEW_STEPS, "review_step_budget", true, async () => outcomeOf(await deps.call("review", params), interpretReview), at);
  if (review.disposition !== "ok") return review;
  at.step = "archive";
  const archive = await step.do("archive", stepOptions("archive"), async () => outcomeOf(await deps.call("archive", params), interpretArchive));
  if (archive.disposition === "wait") {
    // Workflows' sleepUntil takes a Date or epoch milliseconds, not the ISO string the step returns (#954).
    const sendAt = archive.sendAt ? new Date(archive.sendAt) : undefined;
    if (sendAt && Number.isFinite(sendAt.getTime()) && typeof step.sleepUntil === "function") await step.sleepUntil("wait-for-send-time", sendAt);
    else return archive;
  } else if (archive.disposition !== "ok") return archive;
  at.step = "deliver";
  return step.do("deliver", stepOptions("deliver"), async () => outcomeOf(await deps.call("deliver", params), interpretDeliver));
}

/** 一次 Workflow 实例。不是 staging、也不是放行了的生产（production 为 true，#849）时什么都不调用。 */
export async function runReportInstance(params, step, deps) {
  if (deps.environment !== "staging" && !(deps.environment === "production" && deps.production === true)) throw Object.assign(new Error("refused"), { code: "not_staging" });
  instanceId(params?.kind, params?.from, params?.to);
  // #1001: which step was running when the instance failed, for the alert.
  const at = { step: undefined };
  try {
    const outcome = await drive(params, step, deps, at);
    await alertOnce(step, deps, params, outcome);
    return outcome;
  } catch (error) {
    const outcome = { disposition: "stop", runStatus: "failed", reason: reasonCode(error), ...(at.step ? { step: at.step } : {}) };
    try { await alertOnce(step, deps, params, outcome); } catch { /* 告警失败不能盖住原来的错误 */ }
    throw Object.assign(error instanceof Error ? error : new Error("pipeline_failed"), { outcome, code: outcome.reason });
  }
}
