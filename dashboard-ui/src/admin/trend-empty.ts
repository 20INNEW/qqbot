import type { Stats } from '../types'

/**
 * Empty copy for the admin trend chart (#1083). An empty window is not「暂无公开记录」:
 * cloud groups may not have a session_daily_stats_by_group row yet (#887, #1275), so zeros mean the rollup
 * was not produced.
 */
export function adminTrendEmpty(stats: Pick<Stats, 'latestDay' | 'rollup'>): string {
  if (stats.rollup === 'empty') return '此范围内没有记录'
  return stats.latestDay ? `统计尚未产出（最近一行：${stats.latestDay}）` : '统计尚未产出'
}
