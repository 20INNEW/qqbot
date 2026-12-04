// #1296: synthetic accounts, MCP keys and web sessions for the /mcp suites. Nothing here is a real secret, email or QQ number.
import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const ACCOUNT_SECRET = "synthetic-account-secret-never-in-production-0123456789";
/** What the Worker needs to treat accounts and the web agent as answered here. */
export const ACCOUNT_ENV = {
  ACCOUNT_SECRET,
  // #1558: a missing MCP_LIMIT binding makes tools/call fail closed, so suites that are not about the minute limit declare one that admits.
  MCP_LIMIT: { limit: async () => ({ success: true }) },
};
export const QQ = 10001;
const T0 = "2026-10-01T00:00:00.000Z";
const sha = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

/** A well-formed key from one letter: jj_ + 43 base64url characters. Deterministic, so tests can name their keys. */
export const keyOf = (letter: string) => `jj_${letter.repeat(43)}`;
export const sessionToken = (letter: string) => letter.repeat(43);

/**
 * One account with an MCP key and a web session. `qq` binds that (synthetic) QQ number; `inGroup` records the membership
 * answer the site keeps, so the account is a verified member only when both are given and inGroup is true.
 */
export function addAccount(raw: DatabaseSync, opts: { id: string; letter: string; qq?: number; inGroup?: boolean; status?: "active" | "disabled" }) {
  raw.prepare("INSERT INTO users(id, email, created_at, status) VALUES (?,?,?,?)").run(opts.id, `${opts.id}@example.org`, T0, opts.status ?? "active");
  const key = keyOf(opts.letter);
  raw.prepare("INSERT INTO mcp_account_keys(id, user_id, key_hash, label, prefix, created_at) VALUES (?,?,?,?,?,?)")
    .run(`${opts.letter.charCodeAt(0).toString(16).padStart(2, "0")}`.repeat(8), opts.id, sha(key), "测试", `${key.slice(0, 7)}…${key.slice(-4)}`, T0);
  const token = sessionToken(opts.letter);
  raw.prepare("INSERT INTO user_sessions VALUES (?,?,?,?,?)").run(sha(token), opts.id, T0, "2099-01-01T00:00:00.000Z", T0);
  if (opts.qq) {
    raw.prepare("INSERT INTO qq_bindings(user_id, qq_id, status, bound_at) VALUES (?,?,'bound',?)").run(opts.id, opts.qq, T0);
    if (opts.inGroup !== undefined) raw.prepare("INSERT INTO group_membership VALUES (?,?,?)").run(opts.qq, opts.inGroup ? 1 : 0, T0);
  }
  return { id: opts.id, key, token, keyId: `${opts.letter.charCodeAt(0).toString(16).padStart(2, "0")}`.repeat(8) };
}
