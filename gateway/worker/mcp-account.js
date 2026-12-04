// #1296：/mcp 的统一「已登录账号」。工具层只认这里给出的 McpAccount，不关心凭证是 key 还是 OAuth：
//   McpAccount = { userId, tier: "account" | "member", via: "key" | "oauth", credentialId, viewer }
//   - tier 来自网站同一份成员判定（resolveViewer）：绑定了 QQ 且还在群里是 member，其余登录账号是 account；
//   - viewer 是网站读取代码认的身份，内容、昵称、「我的问答」都由它决定，MCP 不另设规则；
//   - 额度、层级、功能范围只看账号（mcp-quota.js 的 planOf），不看 via：key 和 OAuth 拿到的内容和额度完全一样。
// d1-batch.js 和 accounts.js 连着 TypeScript 代码，有凭证要验了才加载（网关的纯 node 测试加载不了 TS）。
// OAuth（#1297）只要往 CREDENTIALS 里加一项 { via: "oauth", accepts, verify }，工具层不用改。
import { looksLikeKey, touchKey, verifyKey } from "./mcp-keys.js";
import { resolveAccessToken } from "./mcp-oauth.js";

/**
 * 凭证解析器。accepts(token) 只看形状，不查库；verify({ env, sql, token, now, waitUntil }) → { userId, credentialId } 或 undefined。
 * 同一个令牌最多有一个解析器认领；没人认领就是无效凭证。
 */
export const CREDENTIALS = [
  {
    via: "key",
    accepts: looksLikeKey,
    async verify({ sql, token, now, waitUntil }) {
      const found = await verifyKey(sql, token);
      if (!found) return undefined;
      const touched = Promise.resolve().then(() => touchKey(sql, found.credentialId, found.lastUsedOn, now()))
        .catch((error) => console.error({ event: "mcp_key_touch_failed", reason: String(error?.name || "Error") }));
      if (waitUntil) waitUntil(touched);
      return { userId: found.userId, credentialId: found.credentialId };
    },
  },
  {
    // #1297：OAuth 访问令牌（jjo_ 前缀），解析成同一个账号，额度和内容和 key 一样。
    via: "oauth",
    accepts: (token) => typeof token === "string" && token.startsWith("jjo_"),
    async verify({ env, token, now }) {
      const grant = await resolveAccessToken(env, token, now);
      // clientLabel 只给用量归类（#1659），不放进账号对象，工具层仍只看账号。
      return grant ? { userId: grant.userId, credentialId: grant.grantId, clientLabel: grant.clientName } : undefined;
    },
  },
];

/** Authorization: Bearer <令牌>。头存在但不是 Bearer 或令牌为空时返回 ""，和没带头（undefined）区分。 */
export function bearerOf(request) {
  const raw = request.headers.get("authorization");
  if (raw === null) return undefined;
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(raw);
  return match ? match[1] : "";
}

/**
 * authenticate(request, env, { now, waitUntil }) → { account, clientLabel? } | { failure }
 * clientLabel 只有 OAuth 会带，是客户端自报的名称，只给用量归类（#1659），不在 account 上。
 * failure：login_required（没带凭证）、invalid_credential（无效、已吊销、账号已停用）、unavailable（账号层没配好）。
 * 账号层要账号在 Worker 上（ACCOUNTS_AT_EDGE=1）：成员判定和「我的问答」都读 Worker 上的 D1，回源的话身份对不上。
 */
export async function authenticate(request, env, { now = Date.now, waitUntil } = {}) {
  const token = bearerOf(request);
  if (token === undefined) return { failure: "login_required" };
  const credential = CREDENTIALS.find((item) => item.accepts(token));
  if (!credential) return { failure: "invalid_credential" };
  const sql = (await import("./d1-batch.js")).sqlOf(env);
  if (!sql || String(env.ACCOUNT_SECRET || "").length < 32) {
    console.error({ event: "mcp_accounts_unconfigured", db: !!sql });
    return { failure: "unavailable" };
  }
  try {
    const found = await credential.verify({ env, sql, token, now, waitUntil });
    if (!found) return { failure: "invalid_credential" };
    // accounts.js 连着账号的 TypeScript 代码，key 验过了才加载（网关的纯 node 测试加载不了 TS，没带凭证的请求也不需要它）。
    const viewer = await (await import("./accounts.js")).userViewer(env, found.userId, { now });
    if (!viewer || viewer.tier === "visitor") return { failure: "invalid_credential" };
    return {
      account: { userId: found.userId, tier: viewer.tier === "member" ? "member" : "account", via: credential.via, credentialId: found.credentialId, viewer },
      clientLabel: found.clientLabel,
    };
  } catch (error) {
    console.error({ event: "mcp_auth_failed", reason: String(error?.name || "Error") });
    return { failure: "unavailable" };
  }
}
