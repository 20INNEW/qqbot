// #1297: a signed-in synthetic account for the MCP tests. Not a test file: it inserts the account, an OAuth grant and a live access
// token into a D1 built from the migrations, so tests can call the real /mcp with `Authorization: Bearer`.
import type { DatabaseSync } from "node:sqlite";

const { hashToken } = await import("../gateway/worker/mcp-oauth.js");

export const USER = "u-synthetic-1";
export const bearerFor = (n: number) => `jjo_${String(n).padStart(43, "t")}`;
const hashes = new Map<number, string>();
for (const n of [1, 2, 3]) hashes.set(n, await hashToken(bearerFor(n)));

/** Seeds client, grant and a one-hour access token for `userId`; returns the bearer. `n` (1 to 3) picks the token. */
export function signIn(raw: DatabaseSync, { userId = USER, n = 1, client = "jjc_synthetic", name = "合成客户端", now = Math.floor(Date.now() / 1000) } = {}) {
  raw.prepare("INSERT OR IGNORE INTO users(id, email, created_at, status) VALUES (?,?,?,'active')").run(userId, `${userId}@example.org`, new Date(now * 1000).toISOString());
  raw.prepare("INSERT OR IGNORE INTO mcp_oauth_clients(client_id, client_name, redirect_uris, created_at) VALUES (?,?,?,?)")
    .run(client, name, JSON.stringify(["https://client.example/callback"]), now);
  raw.prepare("INSERT OR IGNORE INTO mcp_oauth_grants(id, user_id, client_id, created_at) VALUES (?,?,?,?)").run(`jjg_${userId}_${client}`, userId, client, now);
  raw.prepare("INSERT INTO mcp_oauth_tokens(token_hash, kind, grant_id, expires_at) VALUES (?, 'access', ?, ?)").run(hashes.get(n), `jjg_${userId}_${client}`, now + 3600);
  return bearerFor(n);
}
