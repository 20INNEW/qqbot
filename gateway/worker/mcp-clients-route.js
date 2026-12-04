// #1297：网页上「已授权的客户端」。GET 列出登录账号授权过的 OAuth 客户端，DELETE 吊销其中一个。
// 只看得到、只吊销得了自己的：账号来自网站登录会话，不接受参数里的账号。吊销后这个客户端的令牌立刻失效。
import { json, csrfOk } from "./http.js";
import { listGrants, revokeGrant, missingTable } from "./mcp-oauth.js";

const PREFIX = "/api/account/mcp-clients";

/** session() 返回网站登录会话的 Viewer（accounts.js 的 sessionViewer）；账号没配置时返回 undefined。 */
export async function handleMcpClients(request, env, { session }) {
  const url = new URL(request.url);
  const allowed = String(env.ALLOWED_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!allowed.includes(url.hostname.toLowerCase()) || env.MCP_ENABLED !== "1") return json(404, { error: "not found" });
  const id = url.pathname === PREFIX ? undefined : decodeURIComponent(url.pathname.slice(PREFIX.length + 1));
  const method = request.method;
  const wanted = id === undefined ? "GET" : "DELETE";
  if (method !== wanted) return json(405, { error: "method not allowed" }, { Allow: wanted });
  if (id !== undefined && !/^jjg_[\w-]{1,40}$/.test(id)) return json(404, { error: "not found" });
  if (method === "DELETE" && !csrfOk(request)) return json(403, { error: "请求来源不合法" });
  const viewer = await session();
  if (!viewer) return json(503, { error: "账号暂不可用" });
  if (!viewer.userId) return json(401, { error: "未登录" });
  try {
    if (id === undefined) return json(200, { items: await listGrants(env, viewer.userId) });
    return (await revokeGrant(env, viewer.userId, id)) ? json(200, { ok: true }) : json(404, { error: "not found" });
  } catch (error) {
    if (missingTable(error)) return json(503, { error: "暂时不可用" });
    throw error;
  }
}
