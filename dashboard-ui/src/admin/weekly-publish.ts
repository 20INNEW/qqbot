// 后台「每周精选」待发布 (#1208): the wire shape of gateway/worker/admin-weekly-publish-route.js and the pure rules the panel uses.
import type { WeeklyPicks } from '../types'

export const WEEKLY_PUBLISH_PATH = '/api/admin/weekly-publish'
export const weeklyPreviewPath = (week: string) => `${WEEKLY_PUBLISH_PATH}?${new URLSearchParams({ week })}`

export type WeeklyState = 'pending' | 'published' | 'withdrawn'
export interface WeeklyPublishRow {
  week: string
  state: WeeklyState
  generatedAt: string
  publishable: boolean
  summary?: { title: string; count: number }
  preview?: WeeklyPicks
}
export interface WeeklyPublishList { items: WeeklyPublishRow[]; total?: number }

const STATES: readonly WeeklyState[] = ['pending', 'published', 'withdrawn']
const isString = (value: unknown): value is string => typeof value === 'string'

export function isWeeklyPublishList(value: unknown): value is WeeklyPublishList {
  if (!value || typeof value !== 'object' || !Array.isArray((value as WeeklyPublishList).items)) return false
  return (value as WeeklyPublishList).items.every(row => !!row && typeof row === 'object'
    && /^\d{4}-\d{2}-\d{2}$/.test(row.week) && STATES.includes(row.state) && isString(row.generatedAt)
    && typeof row.publishable === 'boolean')
}

/** 状态的文字，就是 #1210 的 weekly_picks.status 三种。 */
export const STATE_LABEL: Record<WeeklyState, string> = { pending: '待发布', published: '公开中', withdrawn: '已撤回' }
export const canPublish = (row: WeeklyPublishRow) => row.publishable && row.state !== 'published'
export const canWithdraw = (row: WeeklyPublishRow) => row.state === 'published'
