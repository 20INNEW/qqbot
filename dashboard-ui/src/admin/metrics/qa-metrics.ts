/**
 * 「问答」tab (#1093). Counts use the admin metrics envelope from #1091
 * (`value` / `previous`, `empty`, success rate in percentage points).
 * 首字、带引用、赞踩、热门问题、未命中原文和「没用」的原因 come from
 * GET /api/admin/analytics-snapshot (#1092). Question text is redacted again (#793).
 */
import { redactQuery } from '../../public/analytics.ts'
import { toCsv, type MetricNumber, type QaMetrics } from '../metrics-client.ts'

export const QA_SNAPSHOT_ISSUE = '1092'

const FORBIDDEN_KEY = /^(email|e-mail|qq|qqid|userid|user_id|userId|ip|password|token|nickname|phone|account|threadid|thread_id)$/i
const LEAK = /[@＠]|[0-9０-９]{5,}/

export type QuestionRow = { text: string; count: number }
export type OutcomeKey = 'ok' | 'failed' | 'timeout' | 'aborted'
export type TierKey = 'guest' | 'email' | 'member'

export type QaDetail = {
  p50Ms: MetricNumber | null
  rateLimited: MetricNumber | null
  outcomes: Record<OutcomeKey, MetricNumber> | null
  retrievedZero: MetricNumber | null
  /** Percentage points, same unit as successRate. */
  retrievedZeroRate: MetricNumber | null
  tiers: Record<TierKey, MetricNumber> | null
}

export type QaSnapshot = {
  available: true
  from: string
  to: string
  asOf: string
  firstTokenP50Ms: number | null
  cited: { withSources: number; successes: number }
  votes: { up: number; down: number }
  notUseful: { inaccurate: number; offTarget: number; slow: number; other: number }
  topQuestions: QuestionRow[]
  missedQuestions: QuestionRow[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** `sources.byKind` is keyed by where a visit came from, and one of those kinds is `QQ` (src/analytics/umami-summary.ts).
 * That key is a source name, not a person's number: it is allowed when every value under it is a plain count. */
const SOURCE_KINDS = /(^|\.)sources\.byKind$/

function forbidden(value: unknown, path = ''): boolean {
  if (Array.isArray(value)) return value.some((item, index) => forbidden(item, `${path}[${index}]`))
  if (!isRecord(value)) return false
  return Object.entries(value).some(([key, child]) => {
    const here = path ? `${path}.${key}` : key
    if (here === 'metrics.tiers.email' && isRecord(child)) return forbidden(child, here)
    if (SOURCE_KINDS.test(here) && isRecord(child)) return !Object.values(child).every(count => typeof count === 'number' && Number.isFinite(count))
    return FORBIDDEN_KEY.test(key) || forbidden(child, here)
  })
}

function leakedString(value: unknown): boolean {
  if (typeof value === 'string') return LEAK.test(value)
  if (Array.isArray(value)) return value.some(leakedString)
  if (!isRecord(value)) return false
  return Object.values(value).some(leakedString)
}

const finiteOrNull = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isFinite(value))

function metricNumber(value: unknown): MetricNumber | null {
  if (!isRecord(value) || !finiteOrNull(value.value) || !finiteOrNull(value.previous)) return null
  return { value: value.value, previous: value.previous }
}

/** Absent field → null. Present but unreadable → undefined, so the caller can reject the body. */
function optionalMetric(source: Record<string, unknown>, key: string): MetricNumber | null | undefined {
  if (!Object.prototype.hasOwnProperty.call(source, key) || source[key] === undefined) return null
  return metricNumber(source[key]) ?? undefined
}

const OUTCOMES: OutcomeKey[] = ['ok', 'failed', 'timeout', 'aborted']
const TIERS: TierKey[] = ['guest', 'email', 'member']

function optionalGroup<K extends string>(source: Record<string, unknown>, key: string, names: readonly K[]): Record<K, MetricNumber> | null | undefined {
  if (!Object.prototype.hasOwnProperty.call(source, key) || source[key] === undefined) return null
  if (!isRecord(source[key])) return undefined
  const group = {} as Record<K, MetricNumber>
  for (const name of names) {
    const metric = metricNumber(source[key][name])
    if (!metric) return undefined
    group[name] = metric
  }
  return group
}

/** Extra问答 fields. Null when the body carries an address-like key or a broken extra field. */
export function readQaDetail(body: QaMetrics): QaDetail | null {
  if (forbidden(body) || leakedString(body)) return null
  const metrics = body.metrics
  if (!metrics) return { p50Ms: null, rateLimited: null, outcomes: null, retrievedZero: null, retrievedZeroRate: null, tiers: null }
  const source = metrics as unknown as Record<string, unknown>
  const p50Ms = optionalMetric(source, 'p50Ms')
  const rateLimited = optionalMetric(source, 'rateLimited')
  const outcomes = optionalGroup(source, 'outcomes', OUTCOMES)
  const retrievedZero = optionalMetric(source, 'retrievedZero')
  const retrievedZeroRate = optionalMetric(source, 'retrievedZeroRate')
  const tiers = optionalGroup(source, 'tiers', TIERS)
  if ([p50Ms, rateLimited, outcomes, retrievedZero, retrievedZeroRate, tiers].some(item => item === undefined)) return null
  return {
    p50Ms: p50Ms ?? null,
    rateLimited: rateLimited ?? null,
    outcomes: outcomes ?? null,
    retrievedZero: retrievedZero ?? null,
    retrievedZeroRate: retrievedZeroRate ?? null,
    tiers: tiers ?? null,
  }
}

/** Successes over completed turns. 429 is not a failure and is not in the denominator. Result is percentage points. */
export function qaSuccessPoints(outcomes: Record<OutcomeKey, number>): number | null {
  const denom = outcomes.ok + outcomes.failed + outcomes.timeout + outcomes.aborted
  return denom ? Math.round((outcomes.ok / denom) * 1000) / 10 : null
}

const whole = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000_000 ? value : undefined

const REASON_KEYS = {
  inaccurate: ['不准确', 'inaccurate'],
  offTarget: ['没回答问题', 'offTarget', 'off_target'],
  slow: ['太慢', 'slow'],
  other: ['其他', 'other'],
} as const

function reasonCount(source: Record<string, unknown>, names: readonly string[]): number {
  for (const name of names) {
    const value = whole(source[name])
    if (value !== undefined) return value
  }
  return 0
}

function questionRows(value: unknown): QuestionRow[] | null {
  if (!Array.isArray(value)) return null
  const rows: QuestionRow[] = []
  for (const item of value) {
    if (!isRecord(item)) return null
    const text = typeof item.text === 'string' ? item.text : typeof item.q === 'string' ? item.q : typeof item.term === 'string' ? item.term : ''
    const count = whole(item.count)
    if (!text.trim() || count === undefined) return null
    rows.push({ text, count })
  }
  return rows
}

function readVotes(value: unknown): QaSnapshot['votes'] | null {
  if (!isRecord(value)) return null
  const up = whole(value.up)
  const down = whole(value.down)
  if (up === undefined || down === undefined) return null
  return { up, down }
}

function readCited(value: unknown): QaSnapshot['cited'] | null {
  if (!isRecord(value)) return null
  const withSources = whole(value.withSources)
  const successes = whole(value.successes)
  if (withSources === undefined || successes === undefined || withSources > successes) return null
  return { withSources, successes }
}

function readReasons(value: unknown): QaSnapshot['notUseful'] | null {
  if (value === undefined) return { inaccurate: 0, offTarget: 0, slow: 0, other: 0 }
  if (!isRecord(value)) return null
  return {
    inaccurate: reasonCount(value, REASON_KEYS.inaccurate),
    offTarget: reasonCount(value, REASON_KEYS.offTarget),
    slow: reasonCount(value, REASON_KEYS.slow),
    other: reasonCount(value, REASON_KEYS.other),
  }
}

function medianAcross(days: { median: number | null }[]): number | null {
  const known = days.map(day => day.median).filter((item): item is number => item !== null)
  return known.length === 1 ? known[0] : null
}

function topRows(counts: Map<string, number>): QuestionRow[] {
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh')).slice(0, 40).map(([text, count]) => ({ text, count }))
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

export function parseQaSnapshot(value: unknown): QaSnapshot | { available: false } | null {
  if (!isRecord(value) || forbidden(value)) return null
  // #1092 writes `items`. The stand-in this tab was built against used `days`; both are one row per day.
  // Cited, votes, missed questions and not-useful reasons are optional: 0046 does not store them.
  const rows = Array.isArray(value.items) ? value.items : Array.isArray(value.days) ? value.days : null
  if (value.available === false || (rows !== null && rows.length === 0)) return { available: false }
  if (rows) return parseSnapshotDays({ ...value, days: rows })
  if (typeof value.from !== 'string' || typeof value.to !== 'string' || !DAY.test(value.from) || !DAY.test(value.to)) return null
  if (typeof value.asOf !== 'string' || !DAY.test(value.asOf)) return null
  const first = value.firstTokenP50Ms === null ? null : whole(value.firstTokenP50Ms)
  const cited = readCited(value.cited)
  const votes = readVotes(value.votes)
  const notUseful = readReasons(value.notUseful ?? value.notUsefulReasons)
  const topQuestions = questionRows(value.topQuestions)
  const missedQuestions = questionRows(value.missedQuestions)
  if (first === undefined || !cited || !votes || !notUseful || !topQuestions || !missedQuestions) return null
  return {
    available: true, from: value.from, to: value.to, asOf: value.asOf, firstTokenP50Ms: first, cited, votes, notUseful,
    topQuestions: topRows(new Map(topQuestions.map(row => [row.text, row.count]))),
    missedQuestions: topRows(new Map(missedQuestions.map(row => [row.text, row.count]))),
  }
}

function parseSnapshotDays(value: Record<string, unknown>): QaSnapshot | { available: false } | null {
  const days = value.days as unknown[]
  let asOf = ''
  const medians: { median: number | null }[] = []
  const cited = { withSources: 0, successes: 0 }
  const votes = { up: 0, down: 0 }
  const notUseful = { inaccurate: 0, offTarget: 0, slow: 0, other: 0 }
  const top = new Map<string, number>()
  const missed = new Map<string, number>()
  for (const day of days) {
    if (!isRecord(day) || typeof day.day !== 'string' || !DAY.test(day.day)) return null
    if (day.day > asOf) asOf = day.day
    const median = day.ask_first_token_ms_median
    if (median !== undefined && median !== null && whole(median) === undefined) return null
    medians.push({ median: median === undefined || median === null ? null : median as number })
    const json = day.json === undefined ? {} : day.json
    if (!isRecord(json) || forbidden(json)) return null
    if (json.cited) {
      const part = readCited(json.cited)
      if (!part) return null
      cited.withSources += part.withSources
      cited.successes += part.successes
    }
    if (json.votes) {
      const part = readVotes(json.votes)
      if (!part) return null
      votes.up += part.up
      votes.down += part.down
    }
    const reasons = readReasons(json.notUsefulReasons ?? json.notUseful)
    if (!reasons) return null
    notUseful.inaccurate += reasons.inaccurate
    notUseful.offTarget += reasons.offTarget
    notUseful.slow += reasons.slow
    notUseful.other += reasons.other
    const questions = json.topQuestions === undefined ? [] : questionRows(json.topQuestions)
    const gaps = json.missedQuestions === undefined ? [] : questionRows(json.missedQuestions)
    if (!questions || !gaps) return null
    for (const row of questions) top.set(row.text, (top.get(row.text) ?? 0) + row.count)
    for (const row of gaps) missed.set(row.text, (missed.get(row.text) ?? 0) + row.count)
  }
  const from = typeof value.from === 'string' && DAY.test(value.from) ? value.from : [...days].map(day => (day as { day: string }).day).sort()[0]
  const to = typeof value.to === 'string' && DAY.test(value.to) ? value.to : asOf
  const explicit = value.firstTokenP50Ms
  const firstTokenP50Ms = explicit === undefined ? medianAcross(medians) : explicit === null ? null : whole(explicit)
  if (firstTokenP50Ms === undefined) return null
  return {
    available: true, from, to, asOf, firstTokenP50Ms: firstTokenP50Ms ?? null, cited, votes, notUseful,
    topQuestions: topRows(top), missedQuestions: topRows(missed),
  }
}

export function snapshotAllZero(snapshot: QaSnapshot): boolean {
  const reasons = Object.values(snapshot.notUseful).every(count => count === 0)
  return snapshot.firstTokenP50Ms === null && snapshot.cited.successes === 0 && snapshot.votes.up === 0 && snapshot.votes.down === 0
    && snapshot.topQuestions.length === 0 && snapshot.missedQuestions.length === 0 && reasons
}

export function presentQuestions(rows: QuestionRow[]): { shown: QuestionRow[]; hidden: number } {
  const shown: QuestionRow[] = []
  let hidden = 0
  for (const row of rows) {
    const text = redactQuery(row.text).replace(/\s+/g, ' ').trim()
    if (!text || LEAK.test(text)) { hidden += 1; continue }
    shown.push({ text: [...text].slice(0, 500).join(''), count: row.count })
    if (shown.length === 10) break
  }
  return { shown, hidden }
}

export function citedRate(cited: QaSnapshot['cited']): number | null {
  return cited.successes ? Math.round((cited.withSources / cited.successes) * 10_000) / 10_000 : null
}

export function countText(value: number | null | undefined): string {
  return value == null ? '—' : value.toLocaleString('zh-CN')
}

export function pointsText(value: number | null | undefined): string {
  if (value == null) return '—'
  const rounded = Math.round(value * 10) / 10
  return `${Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)}%`
}

export function ratioText(rate: number | null): string {
  if (rate == null) return '—'
  return pointsText(Math.round(rate * 1000) / 10)
}

export function durationText(ms: number | null | undefined): string {
  if (ms == null) return '—'
  if (ms < 1000) return `${Math.round(ms)} 毫秒`
  const seconds = Math.round(ms / 100) / 10
  return `${Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)} 秒`
}

export function questionListCsv(rows: QuestionRow[]): string {
  return toCsv(['问题', '次数'], presentQuestions(rows).shown.map(row => [row.text, row.count]))
}

export const OUTCOME_LABEL = [
  ['ok', '成功'],
  ['failed', '失败'],
  ['timeout', '超时'],
  ['aborted', '中止'],
] as const

export const REASON_LABEL = [
  ['inaccurate', '不准确'],
  ['offTarget', '没回答问题'],
  ['slow', '太慢'],
  ['other', '其他'],
] as const

export const TIER_LABEL = { guest: '访客', email: '邮箱用户', member: '群友' } as const
