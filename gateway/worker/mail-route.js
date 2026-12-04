// Route group `mail` (#1035): the account's own mail switches, and the unsubscribe link in each mail.
//   GET  /api/workspace/mail     {weekly, release, available}. `available` is false while sending is off or not
//                                configured here; the page then shows only switches that are on, so they can be turned off.
//                                Logged out: 401 {error, available}.
//   POST /api/workspace/mail     {weekly?, release?} booleans (same-origin). Turning one on while not available is 409.
//   POST /api/mail/unsubscribe   {u, k, t} as JSON from /unsubscribe, or ?u=&k=&t= with the RFC 8058 one-click form body.
//                                No login: the token is a keyed hash of the account id and the kind, so it turns off that one
//                                kind for that one account. No CSRF check: mail clients POST from no origin. GET changes nothing.
// The origin has no such routes. Off with the accounts: without ACCOUNTS_AT_EDGE every path is 404.
import { clientIp, csrfOk, json, readJson, sqlOf } from "./d1-batch.js";
import { sessionViewer } from "./accounts.js";
import { subscriptionMailReady } from "./subscription-mail.js";
import { MAIL_KINDS, UNSUBSCRIBE_PATH, readSubscriptions, setSubscriptions, validUnsubscribe } from "../../src/accounts/subscription-mail.js";

const UNAVAILABLE = { error: "邮件设置暂时不可用" };

async function unsubscribe(request, env, sql) {
  if (request.method !== "POST") return json(405, { error: "method not allowed" });
  if (env.AUTH_LIMIT) {
    const { success } = await env.AUTH_LIMIT.limit({ key: clientIp(request) });
    if (!success) return json(429, { error: "请求过于频繁，请稍后再试" }, { "Retry-After": "60" });
  }
  const url = new URL(request.url);
  const isJson = (request.headers.get("content-type") || "").toLowerCase().startsWith("application/json");
  // The one-click body is `List-Unsubscribe=One-Click`; the link's own values are then in the query.
  const body = isJson ? await readJson(request) : undefined;
  const pick = (key) => (body && typeof body === "object" ? body[key] : undefined) ?? url.searchParams.get(key);
  const u = pick("u"), k = pick("k"), t = pick("t");
  const secret = String(env.ACCOUNT_SECRET || "");
  if (secret.length < 32) return json(503, UNAVAILABLE);
  if (!validUnsubscribe(secret, u, k, t)) return json(400, { error: "退订链接无效" });
  // A deleted account has no row to change. The answer is the same, so a link says nothing about the account.
  if (await sql.prepare("SELECT 1 AS x FROM users WHERE id=?").bind(u).first()) await setSubscriptions(sql, u, { [k]: false });
  return json(200, { ok: true, kind: k });
}

export async function handleMail(request, env, deps = {}) {
  const path = new URL(request.url).pathname;
  const sql = sqlOf(env);
  if (!sql) return json(503, UNAVAILABLE);
  try {
    if (path === UNSUBSCRIBE_PATH) return await unsubscribe(request, env, sql);
    const isPost = request.method === "POST";
    if (!isPost && request.method !== "GET") return json(405, { error: "method not allowed" });
    if (isPost && !csrfOk(request)) return json(403, { error: "请求来源不合法" });
    const viewer = await sessionViewer(request, env, deps);
    if (!viewer) return json(503, UNAVAILABLE);
    const available = subscriptionMailReady(env);
    // `available` also for a visitor: the 更新公告 page offers the login only while there is something to turn on.
    if (viewer.tier === "visitor" || !viewer.userId) return json(401, { error: "请先登录", available });
    if (isPost) {
      const body = await readJson(request);
      const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : [];
      if (!keys.length || keys.some((key) => !MAIL_KINDS.includes(key) || typeof body[key] !== "boolean")) return json(400, { error: "参数无效" });
      if (!available && keys.some((key) => body[key] === true)) return json(409, { error: "邮件订阅还没开放" });
      await setSubscriptions(sql, viewer.userId, body);
    }
    return json(200, { ...(await readSubscriptions(sql, viewer.userId)), available });
  } catch (error) {
    console.error({ event: "mail_settings_failed", reason: String(error?.name || "Error") });
    return json(503, UNAVAILABLE);
  }
}
