// 失败告警走 webhook（Joye 2026-10-14：告警通道改为 webhook）。
// Telegram 仍可发同一段脱敏文字，但默认关闭，只有 TELEGRAM_ALERTS=on 才发。
// 地址、自定义头和 ALERT_WEBHOOK_TOKEN 只在 Worker Secret 里。日志只记事件和原因码，不记地址、头或正文。
// 自定义头成对时原样送出并优先于 token。

import { instanceId, shouldAlert } from "./machine.js";

export const ALERT_SOURCE = "reports";
export const ALERT_TYPE = "report_incomplete";

export function alertText(params, outcome, environment = "staging") {
  const id = instanceId(params.kind, params.from, params.to);
  const reason = typeof outcome?.reason === "string" && /^[a-z0-9_]+$/.test(outcome.reason) ? outcome.reason : "pipeline_failed";
  const status = typeof outcome?.runStatus === "string" && /^[a-z_]+$/.test(outcome.runStatus) ? outcome.runStatus : "failed";
  // #1001: the step that failed and, for a step budget, why its last part continued. Status codes only.
  const code = (value) => typeof value === "string" && /^[a-z0-9_-]{1,80}$/.test(value) ? value : undefined;
  const step = code(outcome?.step), last = code(outcome?.last);
  const where = step ? `（${step}${last ? `，最后一次 ${last}` : ""}）` : "";
  return `[qqbot ${environment}] 报告 ${id} 未完成：${status} ${reason}${where}`;
}

export function alertPayload(params, outcome, env, now) {
  const raw = env?.ENVIRONMENT;
  const environment = typeof raw === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(raw) ? raw : "unspecified";
  return {
    type: ALERT_TYPE,
    env: environment,
    ts: now.toISOString(),
    detail: alertText(params, outcome, environment),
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
  // 自定义头成对时原样送出，并优先于 token。只配 token 时送 Authorization: Bearer。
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

function telegramEnabled(env) {
  return env?.TELEGRAM_ALERTS === "on";
}

async function sendTelegram(env, text, fetchImpl) {
  if (!telegramEnabled(env)) return true;
  const token = env?.TELEGRAM_BOT_TOKEN;
  const chat = env?.TELEGRAM_CHAT_ID;
  if (!token || !chat) {
    console.error({ event: "alert_unsent", reason: "telegram_not_configured", rule: "report_workflow" });
    return false;
  }
  try {
    const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      console.error({ event: "alert_unsent", reason: "telegram_status", status: response.status, rule: "report_workflow" });
      return false;
    }
  } catch (error) {
    console.error({ event: "alert_unsent", reason: String(error?.name || "Error"), rule: "report_workflow" });
    return false;
  }
  return true;
}

/** webhook 发出返回 true。没配 webhook 只记日志并返回 true。配了但发送失败返回 false，由 alert 步骤重试。 */
export async function sendAlert(env, params, outcome, fetchImpl = fetch, now = new Date()) {
  if (!shouldAlert(outcome)) return true;
  const at = now instanceof Date ? now : new Date(now);
  const payload = alertPayload(params, outcome, env, at);
  const target = webhookTarget(env);
  if (!target.configured) {
    console.log({ event: "alert_logged", reason: "webhook_not_configured", rule: "report_workflow" });
    await sendTelegram(env, payload.detail, fetchImpl);
    return true;
  }
  if (!target.ok) {
    console.error({ event: "alert_unsent", reason: target.reason, rule: "report_workflow" });
    return false;
  }
  const auth = authHeader(env);
  if (!auth.ok) {
    console.error({ event: "alert_unsent", reason: auth.reason, rule: "report_workflow" });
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
      console.error({ event: "alert_unsent", reason: "webhook_redirect", status: response.status, rule: "report_workflow" });
      return false;
    }
    if (!response.ok) {
      console.error({ event: "alert_unsent", reason: "webhook_status", status: response.status, rule: "report_workflow" });
      return false;
    }
  } catch (error) {
    console.error({ event: "alert_unsent", reason: String(error?.name || "Error"), rule: "report_workflow" });
    return false;
  }
  await sendTelegram(env, payload.detail, fetchImpl);
  console.log({ event: "alert_sent", rule: "report_workflow" });
  return true;
}
