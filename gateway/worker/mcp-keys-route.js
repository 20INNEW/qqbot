// Route group `mcp-keys` (#1296): the signed-in account's own MCP keys, for the 账号设置 page.
//   GET  /api/workspace/mcp-keys   {keys: [{id, label, display, createdAt, lastUsedOn, revokedAt}], max, endpoint, quota: {daily, perMinute, used, resetsAt}}. Newest first,
//                                  revoked ones included. The key itself is never in a list; only `display`, a prefix and the last 4.
//   POST /api/workspace/mcp-keys   {action: "create", label?} → 201 {key, secret}: `secret` is the whole key, this one time.
//                                  {action: "revoke", id} → 200 {ok: true}; another account's id is 404, as if it did not exist.
// Only the web login cookie counts (sessionViewer): a key can neither list nor create nor revoke keys. POSTs are same-origin
// (csrfOk). Off with the accounts: without ACCOUNTS_AT_EDGE every path is 404.
import { csrfOk, json, readJson, sqlOf } from "./d1-batch.js";
import { sessionViewer } from "./accounts.js";
import { quotaView } from "./mcp-quota.js";
import { MAX_ACTIVE_KEYS, cleanLabel, createKey, listKeys, revokeKey, validKeyId } from "./mcp-keys.js";

const UNAVAILABLE = { error: "MCP key 暂时不可用" };

export async function handleMcpKeys(request, env, deps = {}) {
  const isPost = request.method === "POST";
  if (!isPost && request.method !== "GET") return json(405, { error: "method not allowed" });
  if (isPost && !csrfOk(request)) return json(403, { error: "请求来源不合法" });
  const sql = sqlOf(env);
  const viewer = sql && await sessionViewer(request, env, deps);
  if (!viewer) return json(503, UNAVAILABLE);
  if (viewer.tier === "visitor" || !viewer.userId) return json(401, { error: "请先登录" });
  try {
    if (isPost) {
      let body;
      try { body = await readJson(request); } catch { return json(400, { error: "请求格式不正确" }); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return json(400, { error: "参数无效" });
      if (body.action === "create") {
        const label = cleanLabel(body.label);
        if (label === undefined || Object.keys(body).some((key) => key !== "action" && key !== "label")) return json(400, { error: "名称最多 40 个字" });
        const made = await createKey(sql, viewer.userId, label);
        if (made.error) return json(409, { error: `最多同时保留 ${MAX_ACTIVE_KEYS} 个有效 key，先吊销不用的` });
        return json(201, made);
      }
      if (body.action === "revoke" && Object.keys(body).length === 2 && validKeyId(body.id)) {
        return (await revokeKey(sql, viewer.userId, body.id)) ? json(200, { ok: true }) : json(404, { error: "没有找到这个 key" });
      }
      return json(400, { error: "参数无效" });
    }
    // quota（#1537）：额度规则和今日已用，只有这个账号自己的数字。账号的档位用 viewer 的 userId 算，和 /mcp 同一个函数。
    return json(200, { keys: await listKeys(sql, viewer.userId), max: MAX_ACTIVE_KEYS, endpoint: new URL("/mcp", request.url).href, quota: await quotaView(env, { userId: viewer.userId }) });
  } catch (error) {
    console.error({ event: "mcp_keys_failed", reason: String(error?.name || "Error") });
    return json(503, UNAVAILABLE);
  }
}
