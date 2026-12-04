// #1541: GET /api/admin/mcp-usage 的响应形状和校验。只有计数，没有账号标识或查询词。
export interface McpToolRow { tool: string; calls: number; zeroResults: number; zeroRate: number | null }
export interface McpTierRow { tier: string; calls: number; zeroResults: number; contentReturns: number; activeClients: number }
export interface McpWindowView {
  days: number; from: string; to: string; activeClients: number; legacyAnonymousClients: number
  calls: number; zeroResults: number; zeroRate: number | null; tools: McpToolRow[]; tiers: McpTierRow[]
}
export interface McpUsagePayload { asOf: string; windows: { week: McpWindowView; month: McpWindowView } }

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
const rateOk = (v: unknown) => v === null || num(v)

function isWindow(v: unknown): v is McpWindowView {
  if (!isRec(v)) return false
  return num(v.activeClients) && num(v.legacyAnonymousClients) && num(v.calls) && num(v.zeroResults) && rateOk(v.zeroRate)
    && Array.isArray(v.tools) && v.tools.every(t => isRec(t) && typeof t.tool === 'string' && num(t.calls) && num(t.zeroResults) && rateOk(t.zeroRate))
    && Array.isArray(v.tiers) && v.tiers.every(t => isRec(t) && typeof t.tier === 'string' && num(t.calls) && num(t.zeroResults) && num(t.activeClients))
}
export function isMcpUsage(v: unknown): v is McpUsagePayload {
  return isRec(v) && typeof v.asOf === 'string' && isRec(v.windows) && isWindow(v.windows.week) && isWindow(v.windows.month)
}
export const formatRate = (v: number | null) => (v === null ? '—' : `${v}%`)
export const TIER_LABEL: Record<string, string> = { account: '邮箱账号', member: '已验证群友', anonymous: '历史匿名' }
/** 窗口标签: 7 天是周活，30 天窗口不是周活，只叫活跃客户端。 */
export const windowLabel = (days: number) => (days === 7 ? '近 7 天周活' : `近 ${days} 天活跃客户端`)
/** 工具名单元格: 长名字在 390px 下折行而不撑破列。 */
export const TOOL_NAME_CELL = 'py-1.5 pr-3 w-full max-w-0 break-all'
export const NUM_CELL = 'py-1.5 pl-2 text-right whitespace-nowrap'
// 数字列的表头也不折行：两张表并排时列很窄，「零结果」会被挤成一字一行。
export const NUM_HEAD = 'font-normal py-1.5 pl-2 text-right whitespace-nowrap'
