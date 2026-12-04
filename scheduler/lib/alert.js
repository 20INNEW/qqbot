// Failure notices for #333. Webhook JSON only. A missing address is logged, not thrown.
// The detail line is a task name plus a reason code. No addresses, headers, or message text.
// Optional ALERT_WEBHOOK_TOKEN becomes Authorization: Bearer. A complete custom header wins.

import { productionAllowed } from "./catalog.js";

export const ALERT_SOURCE = "scheduler";
export const ALERT_TYPE = "scheduler_failed";
const CODE = /^[a-z0-9_]+$/;
const TASK = /^[a-z0-9-]{1,40}$/;

export function alertText(task, reason, environment = "staging") {
  const name = typeof task === "string" && TASK.test(task) ? task : "task";
  const code = typeof reason === "string" && CODE.test(reason) ? reason : "failed";
  return `[qqbot ${environment}] scheduler ${name} failed: ${code}`;
}

export function alertPayload(task, reason, env, now) {
  const raw = env?.ENVIRONMENT;
  const environment = typeof raw === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(raw) ? raw : "unspecified";
  return {
    type: ALERT_TYPE,
    env: environment,
    ts: (now instanceof Date ? now : new Date(now)).toISOString(),
    detail: alertText(task, reason, environment),
    source: ALERT_SOURCE,
  };
}

function webhookTarget(env) {
  const raw = typeof env?.ALERT_WEBHOOK_URL === "string" ? env.ALERT_WEBHOOK_URL.trim() : "";
  if (!raw) return { configured: false };
  let url;
  try { url = new URL(raw); } catch { return { configured: true, ok: false, reason: "webhook_url_rejected" }; }
  if (url.protocol !== "https:" || url.username || url.password) return { configured: true, ok: false, reason: "webhook_url_rejected" };
  return { configured: true, ok: true, href: url.href };
}

function authHeader(env) {
  const name = env?.ALERT_WEBHOOK_HEADER;
  const value = env?.ALERT_WEBHOOK_HEADER_VALUE;
  const hasName = typeof name === "string" && name.length > 0;
  const hasValue = typeof value === "string" && value.length > 0;
  // A complete custom pair is sent unchanged and wins over ALERT_WEBHOOK_TOKEN.
  if (hasName || hasValue) {
    if (!hasName || !hasValue || !/^[\x21-\x7e]+$/.test(name) || name.includes(":") || /[\r\n]/.test(value)) {
      return { ok: false, reason: "auth_rejected" };
    }
    return { ok: true, headers: { "content-type": "application/json", [name]: value } };
  }
  const token = typeof env?.ALERT_WEBHOOK_TOKEN === "string" ? env.ALERT_WEBHOOK_TOKEN.trim() : "";
  if (token === "") return { ok: true, headers: { "content-type": "application/json" } };
  if (/[\r\n]/.test(token)) return { ok: false, reason: "auth_rejected" };
  const authorization = /^bearer /i.test(token) ? token : `Bearer ${token}`;
  return { ok: true, headers: { "content-type": "application/json", Authorization: authorization } };
}

/** true when the notice was sent or there was nothing to send. false when a configured webhook failed. */
export async function sendAlert(env, task, reason, fetchImpl = fetch, now = new Date()) {
  if (env?.ENVIRONMENT !== "staging" && !productionAllowed(env)) return true;
  const payload = alertPayload(task, reason, env, now);
  const target = webhookTarget(env);
  if (!target.configured) {
    console.log({ event: "alert_logged", reason: "webhook_not_configured", rule: "scheduler" });
    return true;
  }
  if (!target.ok) {
    console.error({ event: "alert_unsent", reason: target.reason, rule: "scheduler" });
    return false;
  }
  const auth = authHeader(env);
  if (!auth.ok) {
    console.error({ event: "alert_unsent", reason: auth.reason, rule: "scheduler" });
    return false;
  }
  try {
    const response = await fetchImpl(target.href, {
      method: "POST",
      headers: auth.headers,
      body: JSON.stringify(payload),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status >= 300 && response.status < 400) {
      console.error({ event: "alert_unsent", reason: "webhook_redirect", status: response.status, rule: "scheduler" });
      return false;
    }
    if (!response.ok) {
      console.error({ event: "alert_unsent", reason: "webhook_status", status: response.status, rule: "scheduler" });
      return false;
    }
  } catch (error) {
    console.error({ event: "alert_unsent", reason: String(error?.name || "Error"), rule: "scheduler" });
    return false;
  }
  console.log({ event: "alert_sent", rule: "scheduler" });
  return true;
}
