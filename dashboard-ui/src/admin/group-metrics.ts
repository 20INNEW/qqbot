/** Group tab of `GET /api/admin/metrics?section=group` (#1096).
 * The envelope is the one the data page already checks (#1091). This module asks
 * for the extra counts that tab draws, and drops anything else. A group number,
 * a member id or a speaker name makes the payload unusable. Message volume,
 * speakers and hot topics come from `GET /api/stats` (session_daily_stats_by_group, #1123, #1275): `parseActivity`.
 */

import { isDay } from './melbourne-time.ts'
import { emptyCopy, toCsv, type MetricsEmpty } from './metrics-client.ts'

export const SOURCE_MISSING: MetricsEmpty = { kind: 'source-missing', since: null, issue: '887' }
export const ZERO_EMPTY: MetricsEmpty = { kind: 'zero', since: null, issue: null }
export const UNWRITTEN = emptyCopy(SOURCE_MISSING)

export const STATUSES = ['ok', 'refused', 'failed', 'timeout', 'aborted', 'dropped'] as const
export type TurnStatus = (typeof STATUSES)[number]
export type StatusCounts = Record<TurnStatus, number>

/** `previous` is null where the Worker keeps no history: the alert counters are a snapshot. */
export type AlertDetail = { ingestAlerting: number; previous: number | null; ingestFailures: number; mentionOpen: number }

export type AnswerDetail = {
  value: number
  previous: number
  byStatus: StatusCounts
  byFailure: { code: string; count: number }[]
  fallback: number
  toolCalls: number
  p50ms: number | null
  p95ms: number | null
}

export type GroupTabMetrics = {
  from: string
  to: string
  previousFrom: string
  previousTo: string
  asOf: string
  empty: MetricsEmpty | null
  metrics: {
    answers: AnswerDetail
    refusals: { value: number; previous: number }
    alerts: AlertDetail | null
  } | null
}

export const STATUS_LABEL: Record<TurnStatus, string> = {
  ok: '已回答', refused: '模型拒答', failed: '失败', timeout: '超时', aborted: '中断', dropped: '未受理',
}

const FAILURE_LABEL: Record<string, string> = {
  service: '服务错误', authentication: '缺少凭据', no_progress: '没有进展', deadline: '已到时限', stopped: '已停止', reset: '已重置',
}

const FORBIDDEN = /^(grp|group|groupid|group_id|user|userid|user_id|qq|speaker|speakers|member|members|nick|nickname|pseudonym|turn_id|turnid|message_id|messageid)$/i

export function failureLabel(code: string): string {
  return FAILURE_LABEL[code] ?? code
}

export function share(count: number, total: number): string {
  if (total <= 0) return '0%'
  return `${Math.round((count / total) * 100)}%`
}

export function formatMs(ms: number | null): string {
  if (ms === null) return '没有记录'
  if (ms < 1000) return `${ms} 毫秒`
  const seconds = ms / 1000
  return `${Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)} 秒`
}

const shortDay = (day: string) => day.slice(5).replace('-', '/')

export function previousWindow(data: GroupTabMetrics): string {
  return `${shortDay(data.previousFrom)}–${shortDay(data.previousTo)}`
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000_000
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function forbiddenKey(key: string): boolean {
  return FORBIDDEN.test(key)
}

function hasForbidden(value: unknown, depth = 0): boolean {
  if (depth > 8 || !value || typeof value !== 'object') return false
  return Object.entries(value as Record<string, unknown>).some(([key, child]) => forbiddenKey(key) || hasForbidden(child, depth + 1))
}

function readDay(value: unknown): string | null {
  return typeof value === 'string' && isDay(value) ? value : null
}

/** Which empty sentence a count card uses. Null means the number can be drawn. */
export function cardEmpty(section: MetricsEmpty | null, count: number): MetricsEmpty | null {
  if (section) return section
  return count === 0 ? ZERO_EMPTY : null
}

const HEAD = ['指标', '本期', '上期', '说明']

export function answersCsv(data: GroupTabMetrics): string {
  const answers = data.metrics?.answers
  if (!answers) return toCsv(HEAD, [['群聊回答量', '', '', data.empty ? emptyCopy(data.empty) : '']])
  const note = answers.value === 0 ? emptyCopy(ZERO_EMPTY) : ''
  if (answers.value === 0) return toCsv(HEAD, [['群聊回答量', 0, answers.previous, note]])
  return toCsv(HEAD, [
    ['群聊回答量', answers.value, answers.previous, note],
    ...STATUSES.map(status => [STATUS_LABEL[status], answers.byStatus[status], '', '']),
    ['备用回答', answers.fallback, '', ''],
    ['工具调用', answers.toolCalls, '', ''],
    ['耗时 P50（毫秒）', answers.p50ms ?? '', '', ''],
    ['耗时 P95（毫秒）', answers.p95ms ?? '', '', ''],
    ...answers.byFailure.map(row => [failureLabel(row.code), row.count, '', '']),
  ])
}

export function refusalsCsv(data: GroupTabMetrics): string {
  const refusals = data.metrics?.refusals
  if (!refusals) return toCsv(HEAD, [['拒答次数', '', '', data.empty ? emptyCopy(data.empty) : '']])
  const note = refusals.value === 0 ? emptyCopy(ZERO_EMPTY) : '只计次数'
  return toCsv(HEAD, [['拒答次数', refusals.value, refusals.previous, note]])
}

export function alertsCsv(data: GroupTabMetrics): string {
  const alerts = data.metrics?.alerts
  if (!alerts) return toCsv(HEAD, [['接入失败告警', '', '', data.empty ? emptyCopy(data.empty) : '']])
  const quiet = alerts.ingestAlerting + alerts.ingestFailures + alerts.mentionOpen === 0
  const note = quiet ? emptyCopy(ZERO_EMPTY) : '只计群数'
  return toCsv(HEAD, [
    ['接入失败告警', alerts.ingestAlerting, alerts.previous ?? '', note],
    ['连续失败累计', alerts.ingestFailures, '', ''],
    ['未收尾的提及', alerts.mentionOpen, '', ''],
  ])
}

/** The cards export the empty reason and no count when the daily summary has no row for the range. */
export function unwrittenCsv(label: string): string {
  return toCsv(HEAD, [[label, '', '', UNWRITTEN]])
}

/** Activity cards of the tab (#1123): `GET /api/stats` rows summed over the range. */
export const ACTIVITY_TITLES = ['消息量', '参与群友', '热门话题'] as const
export type ActivityTitle = (typeof ACTIVITY_TITLES)[number]

export type ActivityStats =
  | { state: 'data'; user: number; bot: number; speakers: number; topics: { sample: string; count: number }[]; latestDay: string | null; asOf: string | null }
  | { state: 'zero' | 'unproduced'; latestDay: string | null; asOf: string | null }

const TOPIC_LENGTH = 40

/** Only counts and the topic sample are read. Speakers are a number on this body; a name or id anywhere makes it unusable. */
export function parseActivity(value: unknown): ActivityStats | null {
  if (!isRecord(value)) return null
  // dailyTrend rows are `{ date, user, bot }`: `user` there is a count, so the rows are checked below instead.
  const { dailyTrend, ...rest } = value
  if (hasForbidden(rest) || !Array.isArray(dailyTrend)) return null
  const latestDay = value.latestDay === null || value.latestDay === undefined ? null : readDay(value.latestDay)
  if (value.latestDay != null && !latestDay) return null
  const asOf = typeof value.generatedAt === 'string' && !Number.isNaN(Date.parse(value.generatedAt)) ? value.generatedAt : null
  for (const row of dailyTrend) {
    if (!isRecord(row) || !readDay(row.date) || !isCount(row.user) || !isCount(row.bot) || Object.keys(row).length !== 3) return null
  }
  if (dailyTrend.length === 0) {
    return { state: value.rollup === 'empty' ? 'zero' : 'unproduced', latestDay, asOf }
  }
  if (!isCount(value.totalUser) || !isCount(value.totalBot) || !isCount(value.activeSpeakers)) return null
  if (!Array.isArray(value.hotTopics)) return null
  const topics: { sample: string; count: number }[] = []
  for (const item of value.hotTopics) {
    if (!isRecord(item) || typeof item.sample !== 'string' || !isCount(item.count)) return null
    const sample = item.sample.replace(/\s+/g, ' ').trim()
    if (!sample || /\d{5}/.test(sample)) continue
    topics.push({ sample: sample.length > TOPIC_LENGTH ? `${sample.slice(0, TOPIC_LENGTH)}…` : sample, count: item.count })
  }
  const last = dailyTrend[dailyTrend.length - 1] as { date: string }
  return { state: 'data', user: value.totalUser, bot: value.totalBot, speakers: value.activeSpeakers, topics, latestDay: latestDay ?? last.date, asOf }
}

export function isActivityStats(value: unknown): value is ActivityStats {
  return parseActivity(value) !== null
}

/** What an activity card says when the range has no summary row. A quiet window is 0; a missing writer stays #887. */
export function activityEmpty(stats: ActivityStats): MetricsEmpty | null {
  if (stats.state === 'data') return null
  return stats.state === 'zero' ? ZERO_EMPTY : SOURCE_MISSING
}

export function activityCsv(title: ActivityTitle, stats: ActivityStats): string {
  if (stats.state !== 'data') return toCsv(HEAD, [[title, '', '', emptyCopy(activityEmpty(stats)!)]])
  if (title === '消息量') {
    return toCsv(HEAD, [['消息量', stats.user + stats.bot, '', ''], ['群友消息', stats.user, '', ''], ['机器人消息', stats.bot, '', '']])
  }
  if (title === '参与群友') return toCsv(HEAD, [['参与群友', stats.speakers, '', '只计人数']])
  return toCsv(['话题', '条数'], stats.topics.map(topic => [topic.sample, topic.count]))
}
