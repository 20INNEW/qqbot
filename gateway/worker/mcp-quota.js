// #1186、#1296：账号的额度和用量（契约见 https://github.com/Joye-Co/jiajia-mcp/blob/main/docs/mcp.md「层级与限额」）。
// 只有受理的 tools/call 才走这里；初始化、能力发现、列表和 ping 不计。
//   - 分钟额度（#1558）：限流绑定 MCP_LIMIT 只是挡在 D1 之前的粗过滤（按节点计数、最终一致，并发下拦不住），
//     精确的约束是 D1 rate_counters（namespace = 'mcp_minute'）里一条带上限的 upsert；绑定缺失时失败关闭，不放行；
//   - 日额度：rate_counters（namespace = 'mcp_daily'）一条带上限的 upsert 同时检查和计数，被拒绝的不加，不在调用前另读；
//   - 用量：工具返回后一条 upsert，放进 waitUntil，失败只记日志。
// 所以每次受理的调用最多三次 D1 写入（分钟、日额度、用量）；被限流绑定挡下的不写 D1，被日额度拒绝的已经写过一次分钟计数。

// 额度跟着账号走，不看凭证（key 或 OAuth）。档位是给以后的付费档预留的接口：现在只有 free，所有账号同一档，
// 功能范围也不按档位区分（#1296）。加档位时在 PLANS 里加一项、改 planOf，调用方不用动。
// 每分钟额度的数字：D1 精确计数执行的就是它（#1558），账号页和 /mcp 介绍页（#1188）也显示它。wrangler.jsonc 里 MCP_LIMIT 的
// limit 是粗过滤，test/mcp-quota.ts、gateway/test/mcp-intro.test.js 核对两处一致；改数字要两处一起改，并同步 jiajia-mcp 契约（#1537）。
export const MCP_MINUTE_LIMIT = 60;
export const PLANS = { free: { daily: 300, perMinute: MCP_MINUTE_LIMIT } };
export const planOf = (_account) => "free";
export const dailyLimitOf = (account) => PLANS[planOf(account)].daily;
export const minuteLimitOf = (account) => PLANS[planOf(account)].perMinute;
const DAY_SECONDS = 86_400;
const MINUTE_MS = 60_000;

const utcDay = (now) => new Date(now).toISOString().slice(0, 10);
const untilUtcMidnight = (now) => Math.max(1, DAY_SECONDS - Math.floor((now % (DAY_SECONDS * 1000)) / 1000));

// 下一个日界（UTC 0 点）的整点时刻，不带请求时刻的毫秒；账号页据此写「明天 08:00 重置」（#1552）。
export const nextResetAt = (now) => new Date((Math.floor(now / (DAY_SECONDS * 1000)) + 1) * DAY_SECONDS * 1000).toISOString();

/**
 * 额度和用量的客户端标识：HMAC-SHA256(MCP_CLIENT_HASH_KEY, 账号 id)，十六进制。额度和用量表里不出现账号 id 原文，
 * 账号删除后这些行也认不出是谁。没有密钥时返回 undefined：宁可不服务，也不退回存原文或不带密钥的哈希。
 * 轮换密钥后同一个账号会得到新标识，周活去重会断开。
 */
export async function accountClient(env, userId) {
  const secret = env.MCP_CLIENT_HASH_KEY;
  if (typeof secret !== "string" || secret.length < 32) return undefined;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`mcp-account-v1\0${userId}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 接入工具类别：只存类别，不存 clientInfo、User-Agent 或 OAuth client_name 原文。
 * clientInfo.name 仍按联调实测的名字精确匹配（#1533）；给了名字但不在表里就是 unknown，不用别的信号覆盖。
 * 名字缺失时（旧协议的 tools/call 不带 clientInfo，我们不保持会话）才看这次请求：
 * 先是 OAuth 客户端的 client_name，再是 User-Agent 里的产品名。额度不看类别。
 */
export const CLIENT_KIND_LIST = ["claude-code", "cursor", "codex", "claude-web", "chatgpt", "other", "unknown"];
export const CLIENT_KINDS = new Map([
  ["claude-code", "claude-code"],
  ["cursor", "cursor"],
  ["codex-mcp-client", "codex"],
  // 联调过但不在主流类别里的客户端归 other。
  ["gemini-cli-mcp-client", "other"],
]);
// OAuth 元数据文档里的 client_name，不是 clientInfo.name（#1659）。Claude 网页版是「Claude」，ChatGPT 是「ChatGPT」。
const OAUTH_CLIENT_NAMES = new Map([
  ["claude", "claude-web"],
  ["chatgpt", "chatgpt"],
]);
// User-Agent 只认产品名（`/` 前的一段），不认子串。`node` 不在这里：Gemini CLI 的 UA 就是 node（#1533）。
const UA_PRODUCTS = new Map([
  ["cursor", "cursor"],
  ["claude-code", "claude-code"],
  ["codex-mcp-client", "codex"],
]);

const normalized = (value) => (typeof value === "string" ? value.trim().toLowerCase() : "");

function kindFromUserAgent(ua) {
  const raw = typeof ua === "string" ? ua.slice(0, 512) : "";
  if (!raw.trim()) return undefined;
  for (const token of raw.split(/[\s,;]+/)) {
    const product = token.split("/")[0].replace(/^\(+|\)+$/g, "").toLowerCase();
    const kind = UA_PRODUCTS.get(product);
    if (kind) return kind;
  }
  return undefined;
}

export function clientKindOf(meta, hints) {
  const declared = normalized(meta?.["io.modelcontextprotocol/clientInfo"]?.name);
  if (declared) return CLIENT_KINDS.get(declared) || "unknown";
  const oauth = normalized(hints?.oauthClientName);
  if (oauth) {
    const fromOauth = OAUTH_CLIENT_NAMES.get(oauth) || CLIENT_KINDS.get(oauth);
    if (fromOauth) return fromOauth;
  }
  return kindFromUserAgent(hints?.userAgent) || "unknown";
}

/** 限流绑定没配：失败关闭的信号。调用方记日志并返回 unavailable。 */
export class MinuteLimitMissing extends Error {
  constructor() { super("mcp_minute_limit_missing"); this.name = "MinuteLimitMissing"; }
}

/**
 * admit({ env, client, limit, minuteLimit, now }) → { ok: true, day } | { ok: false, retryAfterSeconds }
 * limit 是这个账号的日额度（dailyLimitOf），minuteLimit 是分钟额度（minuteLimitOf）。
 * 同时受分钟和日额度限制时，等待时间按恢复最晚的一项给。
 * 限流绑定缺失时抛 MinuteLimitMissing：宁可不服务，也不让分钟额度悄悄失效（#1558）。
 */
const DAY_RETENTION_MS = 35 * DAY_SECONDS * 1000;

export async function admit({ env, client, limit, minuteLimit = PLANS.free.perMinute, now = Date.now() }) {
  const day = utcDay(now);
  if (!env.MCP_LIMIT) throw new MinuteLimitMissing();
  const dayWait = async () => {
    // 有意多读一次当天计数：两项都限制时按恢复最晚的给等待时间。放行的调用仍然不为额度另读。
    const row = await env.DB.prepare("SELECT count FROM rate_counters WHERE namespace = 'mcp_daily' AND subject = ? AND window = ?").bind(client, day).first();
    return (row?.count ?? 0) >= limit ? untilUtcMidnight(now) : 0;
  };
  const windowEnd = Math.max(1, Math.ceil((MINUTE_MS - (now % MINUTE_MS)) / 1000));
  if (!(await env.MCP_LIMIT.limit({ key: client })).success) {
    return { ok: false, retryAfterSeconds: (await dayWait()) || 60 };
  }
  const minuteBucket = Math.floor(now / MINUTE_MS);
  // 精确的分钟额度：固定一分钟窗口，D1 串行化写入，并发下也不会超过上限。被拒绝的不加。
  const minute = minuteLimit < 1 ? null : await env.DB.prepare(
    `INSERT INTO rate_counters(namespace, subject, window, count, meta, expires_at) VALUES ('mcp_minute', ?, ?, 1, NULL, ?)
     ON CONFLICT(namespace, subject, window) DO UPDATE SET
       count = rate_counters.count + 1,
       expires_at = MAX(rate_counters.expires_at, excluded.expires_at)
     WHERE rate_counters.count < ?
     RETURNING count`,
  ).bind(client, String(minuteBucket), (minuteBucket + 5) * MINUTE_MS, minuteLimit).first();
  if (!minute) return { ok: false, retryAfterSeconds: Math.max(windowEnd, await dayWait()) };
  const row = limit < 1 ? null : await env.DB.prepare(
    `INSERT INTO rate_counters(namespace, subject, window, count, meta, expires_at) VALUES ('mcp_daily', ?, ?, 1, NULL, ?)
     ON CONFLICT(namespace, subject, window) DO UPDATE SET
       count = rate_counters.count + 1,
       expires_at = MAX(rate_counters.expires_at, excluded.expires_at)
     WHERE rate_counters.count < ?
     RETURNING count`,
  ).bind(client, day, now + DAY_RETENTION_MS, limit).first();
  return row ? { ok: true, day } : { ok: false, retryAfterSeconds: untilUtcMidnight(now) };
}

/**
 * 账号页显示的额度规则和今天已用次数（#1537）：只读 rate_counters（namespace = 'mcp_daily'）当天这个账号自己的一行，不新增存储。
 * used 是受理的 tools/call 次数（与日额度同一份计数）；没有 MCP_CLIENT_HASH_KEY 或读失败时是 null，页面只写规则。
 * 日界是 UTC（和 admit 一致），resetsAt 给下一个日界的时间。
 */
export async function quotaView(env, account, now = Date.now()) {
  const daily = dailyLimitOf(account);
  let used = null;
  try {
    const client = await accountClient(env, account.userId);
    if (client) used = (await env.DB.prepare("SELECT count FROM rate_counters WHERE namespace = 'mcp_daily' AND subject = ? AND window = ?").bind(client, utcDay(now)).first())?.count ?? 0;
  } catch (error) {
    console.error({ event: "mcp_quota_view_failed", reason: String(error?.name || "Error") });
  }
  return { daily, perMinute: MCP_MINUTE_LIMIT, used, resetsAt: nextResetAt(now) };
}

/** 工具返回后记一行用量。outcome 是 mcp-tools.js 的 outcomeOf：content、zero 或 error。 */
export function recordUsage(env, { day, client, clientKind, tier, tool, outcome }) {
  return env.DB.prepare(
    `INSERT INTO mcp_usage_daily(day, client, client_kind, tier, tool, calls, zero_results, content_returns)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(day, client, client_kind, tier, tool) DO UPDATE SET
       calls = calls + 1, zero_results = zero_results + excluded.zero_results, content_returns = content_returns + excluded.content_returns`,
  ).bind(day, client, clientKind, tier, tool, outcome === "zero" ? 1 : 0, outcome === "content" ? 1 : 0).run();
}

/** 定时任务：删掉昨天之前的日额度行，每次最多 500 行，量少时几轮就追上。用量表是汇总，不在这里删。 */
export function purgeQuota(env, now = Date.now()) {
  const yesterday = utcDay(now - DAY_SECONDS * 1000);
  const minuteCutoffMs = Math.floor(now / MINUTE_MS) * MINUTE_MS;
  return env.DB.batch([
    env.DB.prepare("DELETE FROM rate_counters WHERE rowid IN (SELECT rowid FROM rate_counters WHERE namespace = 'mcp_daily' AND window < ? LIMIT 500)").bind(yesterday),
    env.DB.prepare("DELETE FROM rate_counters WHERE rowid IN (SELECT rowid FROM rate_counters WHERE expires_at < ? AND namespace = 'mcp_minute' LIMIT 500)").bind(minuteCutoffMs),
  ]);
}
