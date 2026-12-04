// Worker 和群 Worker 之间的步骤契约（#332, #1742）。字段是白名单：多出来的丢掉，正文放不进来。

import { STEPS, instanceId, reportsActive } from "./machine.js";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TRIGGER_KEYS = new Set(["kind", "from", "to"]);
const REQUEST_KEYS = new Set(["v", "environment", "instanceId", "step", "kind", "from", "to"]);
const ENVIRONMENTS = new Set(["staging", "production"]);
const CHANNEL_STATE = new Set(["sent", "failed", "unknown", "sending", "skip", "hold", "pending"]);

export function parseTrigger(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  if (Object.keys(body).some((key) => !TRIGGER_KEYS.has(key))) return null;
  try {
    instanceId(body.kind, body.from, body.to);
  } catch { return null; }
  if (!DATE.test(body.from) || !DATE.test(body.to)) return null;
  return { kind: body.kind, from: body.from, to: body.to };
}

/** environment 是发请求的 Worker 自己的环境（#849）。源站只收 staging 的。 */
export function stepRequest(params, step, environment = "staging") {
  if (!STEPS.includes(step)) throw new Error("unknown report step");
  if (!ENVIRONMENTS.has(environment)) throw new Error("unknown environment");
  return { v: 1, environment, instanceId: instanceId(params.kind, params.from, params.to), step, kind: params.kind, from: params.from, to: params.to };
}

export function parseStepRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  if (Object.keys(body).some((key) => !REQUEST_KEYS.has(key))) return null;
  if (body.v !== 1 || !ENVIRONMENTS.has(body.environment) || !STEPS.includes(body.step)) return null;
  try {
    if (body.instanceId !== instanceId(body.kind, body.from, body.to)) return null;
  } catch { return null; }
  return { v: 1, environment: body.environment, instanceId: body.instanceId, step: body.step, kind: body.kind, from: body.from, to: body.to };
}

function channelState(value) {
  return typeof value === "string" && CHANNEL_STATE.has(value) ? value : undefined;
}

/** 回给 Workflow 的结果只留状态码。 */
export function stepResponse(outcome) {
  if (!outcome || typeof outcome !== "object") return null;
  const disposition = outcome.disposition;
  const runStatus = outcome.runStatus;
  if (!["ok", "retry", "stop", "wait", "hold", "continue"].includes(disposition)) return null;
  if (!["pending", "running", "sent", "no_recommendations", "not_public", "disabled", "failed", "needs_reconciliation"].includes(runStatus)) return null;
  const response = { v: 1, disposition, runStatus };
  if (typeof outcome.reason === "string" && /^[a-z0-9_]+$/.test(outcome.reason)) response.reason = outcome.reason;
  if (typeof outcome.sendAt === "string" && Number.isFinite(Date.parse(outcome.sendAt))) response.sendAt = outcome.sendAt;
  const qq = channelState(outcome.channels?.qq);
  const telegram = channelState(outcome.channels?.telegram);
  if (qq || telegram) response.channels = { ...(qq ? { qq } : {}), ...(telegram ? { telegram } : {}) };
  return response;
}

const digest = async (value) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

export async function sameSecret(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || !given || !expected) return false;
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/**
 * 调用群 Worker 的一步（#334 第 6 项）。走 GROUP_REPORTS 服务绑定，群 Worker 没有公开地址。
 * 群 Worker 回 retry 时抛错（code 是原因），让平台按 stepOptions 重试这一步。
 * 投递步骤不重试，抛错就是失败并告警，不会再发一次。staging，或未关闭的生产（#849）。
 */
export async function callCloud(env, params, step) {
  if (!reportsActive(env)) throw Object.assign(new Error("refused"), { code: "not_staging" });
  if (!env.GROUP_REPORTS || typeof env.GROUP_REPORTS.fetch !== "function") throw Object.assign(new Error("cloud not configured"), { code: "cloud_not_configured" });
  let response;
  try {
    response = await env.GROUP_REPORTS.fetch("https://group-agent/reports/step", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(stepRequest(params, step, env.ENVIRONMENT)),
      signal: AbortSignal.timeout(25 * 60_000),
    });
  } catch (error) {
    // #1001: Workflows shows only the message of each failed attempt, so it names the step and the reason.
    // A request still running at the binding timeout is cloud_timeout, not an unreachable Worker.
    if (error?.name === "TimeoutError") throw Object.assign(new Error(`cloud timeout: ${step}`), { code: "cloud_timeout" });
    throw Object.assign(new Error(`cloud unreachable: ${step}`), { code: "cloud_unreachable" });
  }
  if (!response?.ok) throw Object.assign(new Error(`cloud status ${Number(response?.status) || 0}: ${step}`), { code: "cloud_status" });
  let body;
  try { body = await response.json(); } catch { throw Object.assign(new Error(`cloud response: ${step}`), { code: "cloud_response" }); }
  const parsed = stepResponse(body);
  if (!parsed) throw Object.assign(new Error(`cloud response: ${step}`), { code: "cloud_response" });
  if (parsed.disposition === "retry") throw Object.assign(new Error(`cloud retry: ${parsed.reason ?? "cloud_retry"}`), { code: parsed.reason ?? "cloud_retry" });
  return parsed;
}

/** 统一调用群 Worker。 */
export function stepCaller(env) {
  return (name, params) => callCloud(env, params, name);
}
