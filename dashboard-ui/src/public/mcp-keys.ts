// MCP keys (#1296): the account's own keys for Cursor, Claude Code and the like. The site Worker is the authority
// (gateway/worker/mcp-keys-route.js); this only reads and shapes what it sends.

export type McpKey = { id: string; label: string; display: string; createdAt: string; lastUsedOn: string | null; revokedAt: string | null }
/** Quota rules and today's use (#1537). The numbers come from the Worker (mcp-quota.js), never written here. `used` is null when it cannot be read. */
export type McpQuota = { daily: number; perMinute: number; used: number | null; resetsAt: string }
export type McpKeyList = { keys: McpKey[]; max: number; endpoint: string; quota: McpQuota | null }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function mcpKey(raw: unknown): McpKey | null {
  if (!isRecord(raw)) return null
  const { id, label, display, createdAt, lastUsedOn, revokedAt } = raw
  if (typeof id !== 'string' || typeof label !== 'string' || typeof display !== 'string' || typeof createdAt !== 'string') return null
  if ((lastUsedOn !== null && typeof lastUsedOn !== 'string') || (revokedAt !== null && typeof revokedAt !== 'string')) return null
  return { id, label, display, createdAt, lastUsedOn, revokedAt }
}

const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

/** A quota the page can trust, or null: an older Worker sends none, and a malformed one is not shown. */
export function mcpQuota(raw: unknown): McpQuota | null {
  if (!isRecord(raw) || !count(raw.daily) || !count(raw.perMinute) || typeof raw.resetsAt !== 'string') return null
  if (raw.used !== null && !count(raw.used)) return null
  return { daily: raw.daily, perMinute: raw.perMinute, used: raw.used, resetsAt: raw.resetsAt }
}

export function mcpKeyList(raw: unknown): McpKeyList | null {
  if (!isRecord(raw) || !Array.isArray(raw.keys) || typeof raw.max !== 'number' || typeof raw.endpoint !== 'string') return null
  const keys = raw.keys.map(mcpKey)
  return keys.every((k): k is McpKey => k !== null) ? { keys, max: raw.max, endpoint: raw.endpoint, quota: mcpQuota(raw.quota) } : null
}

/** The rule, in the numbers the Worker sent. */
export const quotaRule = (q: McpQuota) => `每个账号每天 ${q.daily} 次、每分钟 ${q.perMinute} 次；同一账号的所有 key 和授权的客户端共用这份额度。`
export const quotaAskRule = '「问夹夹」(ask) 除了占这里的次数，还占网页「问夹夹」每天的提问次数。'
/** Today's use; the day turns over at 08:00 Beijing time (UTC midnight), like the quota itself. */
export const usedToday = (q: McpQuota) => (q.used === null ? null : quotaExhausted(q) ? `今日已用 ${q.used} / ${q.daily} 次` : `今日已用 ${q.used} / ${q.daily} 次，北京时间 08:00 重置`)
/** Used up for today (#1552): a plain sentence instead of a bare 300 / 300. */
export const quotaExhausted = (q: McpQuota) => q.used !== null && q.used >= q.daily
/** Beijing calendar day (YYYY-MM-DD) of an instant. */
const beijingDay = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10)
/** Used up: the reset is 08:00 Beijing, on the same Beijing day before 08:00 and on the next one after it. The time is only here, not in `usedToday`, when used up. */
export const exhaustedLine = (q: McpQuota, now: number = Date.now()) => {
  const at = Date.parse(q.resetsAt)
  const day = Number.isNaN(at) || beijingDay(at) !== beijingDay(now) ? '明天' : '今天'
  return `额度已用完，${day}北京时间 08:00 重置`
}

/** What the Worker answers to a create: the key row, and the whole key (the only time it is ever shown). */
export function createdKey(raw: unknown): { key: McpKey; secret: string } | null {
  if (!isRecord(raw)) return null
  const key = mcpKey(raw.key)
  return key && typeof raw.secret === 'string' && /^jj_[A-Za-z0-9_-]{43}$/.test(raw.secret) ? { key, secret: raw.secret } : null
}

export const liveKeys = (list: McpKeyList) => list.keys.filter(k => !k.revokedAt)
/** Whether another key can be made: the Worker holds the same limit. */
export const canCreate = (list: McpKeyList) => liveKeys(list).length < list.max

/** The line to paste into a client's config: the header it sends. */
export const authHeader = (secret: string) => `Authorization: Bearer ${secret}`

/** Beijing calendar day of an ISO time, like the rest of the site. */
export const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(iso))

export function usedLine(key: McpKey): string {
  if (key.revokedAt) return `已吊销（${dayOf(key.revokedAt)}）`
  return key.lastUsedOn ? `最近使用 ${key.lastUsedOn}` : '还没用过'
}
