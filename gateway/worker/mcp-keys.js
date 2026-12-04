// #1296：账号 key（jj_…）。生成、列出、吊销，以及 Authorization: Bearer 的校验。
// 只存 SHA-256，原文只在生成那一次返回；key 是 32 字节随机数，直接哈希就够，不需要加盐或 HMAC 密钥。
// 管理（生成、列出、吊销）只认网页登录的 cookie（mcp-keys-route.js），key 不能管理 key。

export const KEY_PREFIX = "jj_";
export const MAX_ACTIVE_KEYS = 5;
export const LABEL_MAX = 40;
const KEY_PATTERN = /^jj_[A-Za-z0-9_-]{43}$/;
const ID_PATTERN = /^[0-9a-f]{16}$/;
export const validKeyId = (id) => typeof id === "string" && ID_PATTERN.test(id);

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const utcDay = (now) => new Date(now).toISOString().slice(0, 10);

export async function hashKey(key) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))));
}

/** 形状合法才去查库；明显不是 key 的值不碰数据库。 */
export const looksLikeKey = (token) => typeof token === "string" && KEY_PATTERN.test(token);

function newKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `${KEY_PREFIX}${btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
}

/** 列表里给人认的一段：前缀加最后 4 位，认不出完整 key。 */
const displayOf = (key) => `${key.slice(0, 7)}…${key.slice(-4)}`;

const rowOf = (row) => ({
  id: row.id, label: row.label, display: row.prefix, createdAt: row.created_at,
  lastUsedOn: row.last_used_on ?? null, revokedAt: row.revoked_at ?? null,
});

/** 本人的 key，新的在前；吊销过的也列出，网页上标「已吊销」。 */
export async function listKeys(sql, userId) {
  const rows = await sql.prepare("SELECT id, label, prefix, created_at, last_used_on, revoked_at FROM mcp_account_keys WHERE user_id=? ORDER BY created_at DESC, id").bind(userId).all();
  return rows.map(rowOf);
}

export function cleanLabel(raw) {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") return undefined;
  const label = raw.replace(/[\u0000-\u001F\u007F\p{Cf}]/gu, "").trim();
  return [...label].length <= LABEL_MAX ? label : undefined;
}

/**
 * 生成一个 key。返回 { key, secret }，secret 只此一次；已有 MAX_ACTIVE_KEYS 个有效 key 时返回 { error: "limit" }。
 * 上限检查和插入在同一条语句里，并发生成也不会超。
 */
export async function createKey(sql, userId, label, now = Date.now()) {
  const secret = newKey();
  const id = hex(crypto.getRandomValues(new Uint8Array(8)));
  const createdAt = new Date(now).toISOString();
  const text = label || "未命名";
  const done = await sql.prepare(
    `INSERT INTO mcp_account_keys(id, user_id, key_hash, label, prefix, created_at)
     SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM mcp_account_keys WHERE user_id=? AND revoked_at IS NULL) < ?`,
  ).bind(id, userId, await hashKey(secret), text, displayOf(secret), createdAt, userId, MAX_ACTIVE_KEYS).run();
  if (done.changes !== 1) return { error: "limit" };
  return { key: rowOf({ id, label: text, prefix: displayOf(secret), created_at: createdAt }), secret };
}

/** 吊销本人的一个 key。别人的 id 和不存在的 id 一样：false。已吊销的再吊销也是 true，不改时间。 */
export async function revokeKey(sql, userId, id, now = Date.now()) {
  if (!validKeyId(id)) return false;
  const row = await sql.prepare("SELECT revoked_at FROM mcp_account_keys WHERE id=? AND user_id=?").bind(id, userId).first();
  if (!row) return false;
  if (row.revoked_at === null) {
    await sql.prepare("UPDATE mcp_account_keys SET revoked_at=? WHERE id=? AND user_id=? AND revoked_at IS NULL").bind(new Date(now).toISOString(), id, userId).run();
  }
  return true;
}

/**
 * #1303：解绑 QQ 时吊销这个账号所有未吊销的 key，用过没用过都吊销。放进解绑的同一批写入、在改绑定之前执行，
 * 所以只在确实还绑着时生效（src/accounts/binding.ts 的 OnUnbind）。理由见 jiajia-mcp 契约「凭证失效规则」：
 * 免得旧 key 在账号换绑另一个 QQ 后读到新身份的本人记录。退群不走这里，只降为账号权限。
 */
export const revokeKeysOnUnbind = (sql, userId, at) => sql.prepare(
  "UPDATE mcp_account_keys SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM qq_bindings WHERE user_id=? AND status='bound')",
).bind(at, userId, userId);

/**
 * Bearer 令牌 → { userId, credentialId } 或 undefined（不是有效 key：形状不对、不存在、已吊销、账号已停用或删除）。
 * 一次读：key 表和 users 连查，停用的账号立刻失效。
 */
export async function verifyKey(sql, token) {
  if (!looksLikeKey(token)) return undefined;
  const row = await sql.prepare(
    `SELECT k.id AS id, k.user_id AS user_id, k.last_used_on AS last_used_on FROM mcp_account_keys k JOIN users u ON u.id = k.user_id
     WHERE k.key_hash=? AND k.revoked_at IS NULL AND u.status='active'`,
  ).bind(await hashKey(token)).first();
  return row ? { userId: row.user_id, credentialId: row.id, lastUsedOn: row.last_used_on ?? null } : undefined;
}

/** 当天第一次用时记一笔（精确到天）；已经是今天就不写。放进 waitUntil，失败只记日志。 */
export function touchKey(sql, credentialId, lastUsedOn, now = Date.now()) {
  const today = utcDay(now);
  if (lastUsedOn === today) return Promise.resolve();
  return sql.prepare("UPDATE mcp_account_keys SET last_used_on=? WHERE id=? AND (last_used_on IS NULL OR last_used_on < ?)").bind(today, credentialId, today).run();
}
