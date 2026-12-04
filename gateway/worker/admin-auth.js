// Admin gate for the dashboard route groups (#335). Password sessions live in D1 as a hash.
// Staging Access is an admin only when ENVIRONMENT is staging and the address is on ADMIN_EMAILS.
import { createHash } from "node:crypto";
import { isAdminEmail } from "../../src/accounts/auth-api.js";
import { cookie, csrfOk, json } from "./http.js";
import { sqlOf } from "./d1-batch.js";

export const ADMIN_COOKIE = "qb_dash";
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

export function tokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

export async function passwordVia(request, env) {
  const token = cookie(request, ADMIN_COOKIE);
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const sql = sqlOf(env);
  if (!sql) return null;
  const row = await sql.prepare("SELECT expires_at FROM admin_sessions WHERE token_hash = ?").bind(tokenHash(token)).first();
  if (!row || row.expires_at <= new Date().toISOString()) return null;
  return "password";
}

export async function accessVia(request, env) {
  if (env?.ENVIRONMENT !== "staging") return null;
  const { accessEmail } = await import("./index.js");
  const email = await accessEmail(request, env);
  return email && isAdminEmail(email, env.ADMIN_EMAILS) ? "access" : null;
}

/** "password", "access", or null. */
export async function adminVia(request, env) {
  return (await passwordVia(request, env)) || (await accessVia(request, env));
}

/** A Response when the caller is not an admin or the POST fails CSRF. Otherwise the via string. */
export async function adminGate(request, env) {
  if (!["GET", "POST", "HEAD"].includes(request.method)) return json(405, { error: "method not allowed" });
  if (request.method === "POST" && !csrfOk(request)) return json(403, { error: "请求来源不合法" });
  const via = await adminVia(request, env);
  if (!via) return json(401, { error: "未登录" });
  return via;
}

export function sessionExpiry(now = Date.now()) {
  return new Date(now + SESSION_MS).toISOString();
}

export const SESSION_MAX_AGE = Math.floor(SESSION_MS / 1000);
