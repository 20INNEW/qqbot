// 告警出口（#319，webhook #424）。默认只 POST JSON 到 ALERT_WEBHOOK_URL。
// Telegram 可选，默认关；只有 ALERT_TELEGRAM 写成 on / 1 / true 才发。正式告警不再走 Telegram。
// 正文和源站其他告警出口同一套字段（#539）：source、type、env、ts、detail。本出口的 source 固定是 monitor。
// 可选鉴权：成对的 ALERT_WEBHOOK_HEADER / ALERT_WEBHOOK_HEADER_VALUE 原样送出，
// 或只配 ALERT_WEBHOOK_TOKEN，由代码送 Authorization: Bearer。地址、头和令牌都不进日志。
// 通知内容只有固定的运维文字和数字，不含群号、QQ 号或消息内容。

const TELEGRAM_ON = new Set(["1", "true", "on"]);
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const BLOCKED_HEADERS = new Set(["connection", "content-length", "content-type", "host", "keep-alive", "te", "trailer", "transfer-encoding", "upgrade"]);

/** 默认关。只有写成 on / 1 / true 才发 Telegram。 */
function telegramAlertsEnabled(env) {
  return TELEGRAM_ON.has(String(env?.ALERT_TELEGRAM ?? "").trim().toLowerCase());
}

/** 自定义头成对时原样送出，并优先于 token。只配 token 时送 Authorization: Bearer。 */
function webhookAuth(env) {
  const name = typeof env.ALERT_WEBHOOK_HEADER === "string" ? env.ALERT_WEBHOOK_HEADER.trim() : "";
  const value = typeof env.ALERT_WEBHOOK_HEADER_VALUE === "string" ? env.ALERT_WEBHOOK_HEADER_VALUE : "";
  if (name !== "" || value !== "") {
    if (name === "" || value === "" || !HEADER_NAME.test(name) || BLOCKED_HEADERS.has(name.toLowerCase()) || /[\r\n]/.test(value)) return { ok: false };
    return { ok: true, name, value };
  }
  const token = typeof env.ALERT_WEBHOOK_TOKEN === "string" ? env.ALERT_WEBHOOK_TOKEN.trim() : "";
  if (token === "") return { ok: true };
  if (/[\r\n]/.test(token)) return { ok: false };
  return { ok: true, name: "Authorization", value: /^bearer /i.test(token) ? token : `Bearer ${token}` };
}

function logUnsent(notice, reason, status, channel) {
  const entry = { event: "alert_unsent", reason };
  if (status !== undefined) entry.status = status;
  entry.rule = notice.rule;
  entry.kind = notice.kind;
  if (channel) entry.channel = channel;
  console.error(entry);
}

function logSent(notice) {
  console.log({ event: "alert_sent", rule: notice.rule, kind: notice.kind });
}

async function postTelegram(env, notice, text, fetchImpl, channel) {
  const token = env.TELEGRAM_BOT_TOKEN, chat = env.TELEGRAM_CHAT_ID;
  if (!token || !chat) {
    logUnsent(notice, "not_configured", undefined, channel);
    return false;
  }
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      logUnsent(notice, "telegram_status", res.status, channel);
      return false;
    }
  } catch (e) {
    // 错误信息里可能带请求地址（含令牌），只记错误类型。
    logUnsent(notice, String(e?.name || "Error"), undefined, channel);
    return false;
  }
  return true;
}

async function postWebhook(env, notice, label, url, fetchImpl) {
  const auth = webhookAuth(env);
  if (!auth.ok) {
    logUnsent(notice, "webhook_auth", undefined, "webhook");
    return false;
  }
  const headers = { "content-type": "application/json" };
  if (auth.name) headers[auth.name] = auth.value;
  try {
    // manual，不用 error：workerd 不接受 redirect: "error"（#388）。3xx 不是成功，鉴权头也不跟着跳转走。
    const res = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ source: "monitor", type: notice.rule, env: label, ts: new Date().toISOString(), detail: String(notice.text ?? "") }),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      logUnsent(notice, "webhook_status", res.status, "webhook");
      return false;
    }
  } catch (e) {
    logUnsent(notice, String(e?.name || "Error"), undefined, "webhook");
    return false;
  }
  return true;
}

/**
 * 发出返回 true；没配置或 webhook 失败返回 false（调用方会在下一次检查时重试）。
 * 配了 webhook 时以它的结果为准。Telegram 开着只是附加；它失败不会把已经送达的 webhook 再发一遍。
 */
export async function notify(env, notice, fetchImpl = fetch) {
  const label = String(env.LABEL || "生产").slice(0, 20);
  const text = `[qqbot ${label}] ${notice.text}`;
  const webhookUrl = typeof env.ALERT_WEBHOOK_URL === "string" ? env.ALERT_WEBHOOK_URL.trim() : "";
  const telegramOn = telegramAlertsEnabled(env);
  if (!webhookUrl) {
    if (!telegramOn) {
      logUnsent(notice, "not_configured");
      return false;
    }
    const ok = await postTelegram(env, notice, text, fetchImpl);
    if (ok) logSent(notice);
    return ok;
  }
  const webhookOk = await postWebhook(env, notice, label, webhookUrl, fetchImpl);
  if (telegramOn) await postTelegram(env, notice, text, fetchImpl, "telegram");
  if (webhookOk) {
    logSent(notice);
    return true;
  }
  return false;
}
