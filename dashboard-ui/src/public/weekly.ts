// 每周精选 (#1208) 里页面和测试共用的纯规则。Worker 一侧是 gateway/lib/weekly-picks.js。

/** 条目只链到本站公开的问答和答案。Worker 已经丢掉别的地址，这里是同一条规则。 */
const SOURCE = /^\/(?:qa|a)\/[A-Za-z0-9._~%-]{1,1000}$/
export const weeklySource = (path: string): string | undefined => SOURCE.test(path) ? path : undefined
/** 真实存在的日期：2026-02-30、2026-13-01 这类不算。和 gateway/lib/weekly-picks.js 的 isWeekDay 同一条规则。 */
export function isWeekDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  if (m < 1 || m > 12 || d < 1) return false
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}
export const weeklyRange = (week: string, weekEnd: string) => `${week} – ${weekEnd}`

export const WEEKLY_EMPTY_WEEK = '这一周还没有可公开的精选。'
export const WEEKLY_EMPTY_LIST = '还没有发布过每周精选。'
