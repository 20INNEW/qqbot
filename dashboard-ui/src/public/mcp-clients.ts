// 已授权的 MCP 客户端 (#1297): the account's list from GET /api/account/mcp-clients and the revoke call.
// The Worker is the authority (gateway/worker/mcp-clients-route.js); this only reads and shapes.
import { beijingTime } from './present.ts'

/** When the grant was created, in Beijing time, with the zone named (#1528). */
export const grantedAt = (iso: string) => `${beijingTime(iso)}（北京时间）`

export type McpClient = { id: string; name: string; host?: string; createdAt: string }

const ID = /^jjg_[\w-]{1,40}$/

/** The list the Worker sends: only well-formed rows, no other field is carried along. Null when the body is not a list. */
export function mcpClients(raw: unknown): McpClient[] | null {
  const items = (raw as { items?: unknown } | null)?.items
  if (!Array.isArray(items)) return null
  return items.flatMap((row: unknown) => {
    const r = row as Record<string, unknown> | null
    return r && typeof r.id === 'string' && ID.test(r.id) && typeof r.name === 'string' && typeof r.createdAt === 'string' && !Number.isNaN(Date.parse(r.createdAt))
      ? [{ id: r.id, name: r.name, ...(typeof r.host === 'string' && r.host ? { host: r.host.slice(0, 120) } : {}), createdAt: r.createdAt }] : []
  })
}

export const revokePath = (id: string) => `/api/account/mcp-clients/${encodeURIComponent(id)}`
