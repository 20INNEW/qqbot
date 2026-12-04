/** Typed client for `GET /api/admin/metrics` (#1087–#1089). The route is built in
 * parallel; the page and the loopback mock speak this shape until it lands.
 * Counts only: a response that smuggles an account id in a label is rejected.
 */

import { isDay, presetRange, type RangeKey } from './melbourne-time.ts'

export const DATA_TABS = [
  ['overview', '概览'],
  ['qa', '问答'],
  ['users', '用户与留存'],
  ['content', '内容与知识库'],
  ['group', '群聊'],
  ['traffic', '流量与爬虫'],
  ['model', '模型与成本'],
  ['health', '系统健康'],
] as const

export type DataTab = (typeof DATA_TABS)[number][0]

export const RANGE_OPTIONS = [
  ['today', '今天'],
  ['7', '7 天'],
  ['30', '30 天'],
  ['90', '90 天'],
  ['custom', '自定义'],
] as const

export type RangeSelection = RangeKey | 'custom'

export type DataSelection = { tab: DataTab; range: RangeSelection; from: string; to: string }

/** Sections the parallel route will serve. Overview reads the first four. */
export const METRICS_SECTIONS = ['qa', 'users', 'group', 'ops', 'content', 'model', 'health'] as const
export type MetricsSection = (typeof METRICS_SECTIONS)[number]
export type OverviewSection = 'qa' | 'users' | 'group' | 'ops'

/** A count, or a rate in percentage points (91.2 means 91.2%, not 0.912). */
export type MetricNumber = { value: number | null; previous: number | null }

export type EmptyKind = 'zero' | 'before-recording' | 'source-missing'
export type MetricsEmpty = { kind: EmptyKind; since: string | null; issue: string | null }

type Envelope = {
  section: OverviewSection
  from: string
  to: string
  previousFrom: string
  previousTo: string
  asOf: string
  empty: MetricsEmpty | null
}

/** One Melbourne day of answered web turns (#1332). Nulls: no answered turn that day. */
export type PaceDay = {
  day: string
  turns: number
  p50Ms: number | null
  p90Ms: number | null
  over30s: number
  avgToolCalls: number | null
  avgOutputTokens: number | null
}
/** `fired`: the 90th percentile was over `thresholdMs` on `days` adjacent days, the latest run ending `lastDay`. */
export type PaceAlert = { fired: boolean; thresholdMs: number; days: number; lastDay: string | null }

export type QaMetrics = Envelope & {
  section: 'qa'
  metrics: { questions: MetricNumber; successRate: MetricNumber; p95Ms: MetricNumber } | null
  pace?: PaceDay[]
  paceAlert?: PaceAlert
}
export type UsersMetrics = Envelope & { section: 'users'; metrics: { activeAccounts: MetricNumber } | null }
export type GroupMetrics = Envelope & { section: 'group'; metrics: { answers: MetricNumber } | null }
export type OpsMetrics = Envelope & {
  section: 'ops'
  metrics: { reportWindow: 'ok' | 'abnormal'; crawler5xx: MetricNumber; feedbackBacklog: MetricNumber } | null
}
export type OverviewMetrics = QaMetrics | UsersMetrics | GroupMetrics | OpsMetrics

const SUCCESS_DROP_POINTS = 5
const P95_RISE = 1.5

export function isDataTab(value: string | null): value is DataTab {
  return DATA_TABS.some(([id]) => id === value)
}

export function readSelection(search: string): DataSelection {
  const params = new URLSearchParams(search)
  const tab = isDataTab(params.get('tab')) ? params.get('tab') as DataTab : 'overview'
  const raw = params.get('range')
  const range: RangeSelection = raw === 'today' || raw === '7' || raw === '30' || raw === '90' || raw === 'custom' ? raw : '7'
  if (range !== 'custom') return { tab, range, from: '', to: '' }
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  if (isDay(from) && isDay(to) && from <= to) return { tab, range, from, to }
  return { tab, range, from: '', to: '' }
}

export function selectionBounds(selection: DataSelection, now: Date): { from: string; to: string; ready: boolean } {
  if (selection.range === 'custom') {
    const ready = isDay(selection.from) && isDay(selection.to) && selection.from <= selection.to
    return { from: selection.from, to: selection.to, ready }
  }
  return { ...presetRange(selection.range, now), ready: true }
}

/** #1429: the admin sections that live in the URL (`?section=`), so a reload returns to the section the user was on. `数据` keeps its own `tab`; the home section carries nothing. */
export const ADMIN_SECTIONS = ['knowledge', 'interviews', 'reports', 'trends', 'entries', 'topics', 'feedback', 'review', 'models', 'settings'] as const
export function adminSectionFromSearch(search: string): (typeof ADMIN_SECTIONS)[number] | null {
  const value = new URLSearchParams(search).get('section')
  return ADMIN_SECTIONS.find(id => id === value) ?? null
}

/** #1429: a `?section=` that names no section (a typo, a removed one) is dropped so the address reads `/admin`; null when the address is already fine. */
export function adminSearchWithoutBadSection(search: string): string | null {
  const params = new URLSearchParams(search)
  if (!params.has('section') || adminSectionFromSearch(search)) return null
  params.delete('section')
  const text = params.toString()
  return text ? `?${text}` : ''
}

/** Query string for the admin shell. `数据` keeps `tab` and `range`; other pages drop them and record themselves as `section`. */
export function adminSearchForTab(tab: string, search: string): string {
  const params = new URLSearchParams(search)
  params.delete('section')
  if (tab === 'data') {
    if (!isDataTab(params.get('tab'))) params.set('tab', 'overview')
    if (!params.get('range')) params.set('range', '7')
    const text = params.toString()
    return text ? `?${text}` : ''
  }
  for (const key of ['tab', 'range', 'from', 'to']) params.delete(key)
  if ((ADMIN_SECTIONS as readonly string[]).includes(tab)) params.set('section', tab)
  const text = params.toString()
  return text ? `?${text}` : ''
}

export function writeSelection(search: string, selection: DataSelection): string {
  const params = new URLSearchParams(search)
  params.set('tab', selection.tab)
  params.set('range', selection.range)
  if (selection.range === 'custom' && selection.from && selection.to) {
    params.set('from', selection.from)
    params.set('to', selection.to)
  } else {
    params.delete('from')
    params.delete('to')
  }
  return `?${params.toString()}`
}

export function metricsPath(section: MetricsSection, from: string, to: string): string {
  return `/api/admin/metrics?${new URLSearchParams({ section, from, to })}`
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const isFiniteOrNull = (value: unknown): value is number | null => value === null || (typeof value === 'number' && Number.isFinite(value))

function isMetricNumber(value: unknown): value is MetricNumber {
  return isRecord(value) && isFiniteOrNull(value.value) && isFiniteOrNull(value.previous)
}

function isEmpty(value: unknown): value is MetricsEmpty {
  if (!isRecord(value)) return false
  if (value.kind !== 'zero' && value.kind !== 'before-recording' && value.kind !== 'source-missing') return false
  if (!(value.since === null || (typeof value.since === 'string' && isDay(value.since)))) return false
  if (!(value.issue === null || (typeof value.issue === 'string' && /^\d{1,6}$/.test(value.issue)))) return false
  return true
}

function isEnvelope(value: unknown, section: OverviewSection): value is Envelope & { metrics: Record<string, unknown> | null } {
  if (!isRecord(value) || value.section !== section) return false
  if (typeof value.from !== 'string' || !isDay(value.from) || typeof value.to !== 'string' || !isDay(value.to)) return false
  if (typeof value.previousFrom !== 'string' || !isDay(value.previousFrom) || typeof value.previousTo !== 'string' || !isDay(value.previousTo)) return false
  if (typeof value.asOf !== 'string' || Number.isNaN(Date.parse(value.asOf))) return false
  if (!(value.empty === null || isEmpty(value.empty))) return false
  if (value.metrics === null) return value.empty !== null
  return isRecord(value.metrics)
}

export function isQaMetrics(value: unknown): value is QaMetrics {
  if (!isEnvelope(value, 'qa')) return false
  if (value.metrics === null) return true
  return isMetricNumber(value.metrics.questions) && isMetricNumber(value.metrics.successRate) && isMetricNumber(value.metrics.p95Ms)
}

export function isUsersMetrics(value: unknown): value is UsersMetrics {
  if (!isEnvelope(value, 'users')) return false
  return value.metrics === null || isMetricNumber(value.metrics.activeAccounts)
}

export function isGroupMetrics(value: unknown): value is GroupMetrics {
  if (!isEnvelope(value, 'group')) return false
  return value.metrics === null || isMetricNumber(value.metrics.answers)
}

export function isOpsMetrics(value: unknown): value is OpsMetrics {
  if (!isEnvelope(value, 'ops')) return false
  if (value.metrics === null) return true
  return (value.metrics.reportWindow === 'ok' || value.metrics.reportWindow === 'abnormal')
    && isMetricNumber(value.metrics.crawler5xx) && isMetricNumber(value.metrics.feedbackBacklog)
}

/** What `GET /api/admin/metrics` really sends (gateway/worker/admin-metrics-route.js): a flat body with `previous: {from, to}`
 * and per-metric `{ current, previous, ratio | points }`, rates as fractions. The cards read the envelope above, so
 * `normalize*` maps the wire body to it and `is*Wire` is the validator the fetch uses. (#1215) */
export type Compare = { current: number | null; previous: number | null }
export type WireHead = { section: string; from: string; to: string; previous: { from: string; to: string }; asOf: string }
export type QaWire = WireHead & { questions: Compare; successRate: Compare; p95Ms: Compare; p50Ms?: Compare; status?: Record<string, Compare>; missedShare?: Compare; pace?: PaceDay[]; paceAlert?: PaceAlert }
export type UsersWire = WireHead & { activeAccounts: { value: number; previous: number } }
export type GroupWire = WireHead & { answered: Compare }
export type OpsWire = WireHead

export const isCompare = (value: unknown): value is Compare => isRecord(value) && isFiniteOrNull(value.current) && isFiniteOrNull(value.previous)

export function isWireHead(value: unknown, section: string): value is WireHead {
  return isRecord(value) && value.section === section && typeof value.from === 'string' && isDay(value.from) && typeof value.to === 'string' && isDay(value.to)
    && isRecord(value.previous) && typeof value.previous.from === 'string' && isDay(value.previous.from) && typeof value.previous.to === 'string' && isDay(value.previous.to)
    && typeof value.asOf === 'string' && !Number.isNaN(Date.parse(value.asOf))
}

export const head = <S extends string>(wire: WireHead, section: S) => ({
  section, from: wire.from, to: wire.to, previousFrom: wire.previous.from, previousTo: wire.previous.to, asOf: wire.asOf, empty: null,
})

/** `scale` 100 turns the Worker's fraction into percentage points, kept to one decimal. */
export function metricOf(value: Compare, scale = 1): MetricNumber {
  const read = (n: number | null) => n === null ? null : scale === 1 ? n : Math.round(n * scale * 10) / 10
  return { value: read(value.current), previous: read(value.previous) }
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0
const isPaceDay = (value: unknown): value is PaceDay => isRecord(value) && typeof value.day === 'string' && isDay(value.day) && isCount(value.turns) && isCount(value.over30s)
  && isFiniteOrNull(value.p50Ms) && isFiniteOrNull(value.p90Ms) && isFiniteOrNull(value.avgToolCalls) && isFiniteOrNull(value.avgOutputTokens)
const isPaceAlert = (value: unknown): value is PaceAlert => isRecord(value) && typeof value.fired === 'boolean' && isCount(value.thresholdMs) && isCount(value.days)
  && (value.lastDay === null || (typeof value.lastDay === 'string' && isDay(value.lastDay)))

export function isQaWire(value: unknown): value is QaWire {
  if (!isWireHead(value, 'qa')) return false
  const body = value as unknown as Record<string, unknown>
  if (!isCompare(body.questions) || !isCompare(body.successRate) || !isCompare(body.p95Ms)) return false
  if (body.p50Ms !== undefined && !isCompare(body.p50Ms)) return false
  if (body.missedShare !== undefined && !isCompare(body.missedShare)) return false
  if (body.pace !== undefined && !(Array.isArray(body.pace) && body.pace.every(isPaceDay))) return false
  if (body.paceAlert !== undefined && !isPaceAlert(body.paceAlert)) return false
  if (body.status !== undefined && !(isRecord(body.status) && Object.values(body.status).every(isCompare))) return false
  return true
}

export function isUsersWire(value: unknown): value is UsersWire {
  return isWireHead(value, 'users') && isMetricNumber((value as unknown as Record<string, unknown>).activeAccounts)
}

export function isGroupWire(value: unknown): value is GroupWire {
  return isWireHead(value, 'group') && isCompare((value as unknown as Record<string, unknown>).answered)
}

export function isOpsWire(value: unknown): value is OpsWire {
  return isWireHead(value, 'ops')
}

export function normalizeQa(wire: QaWire): QaMetrics {
  const outcomes = wire.status && ['ok', 'failed', 'timeout', 'aborted'].every(key => wire.status![key])
    ? Object.fromEntries(['ok', 'failed', 'timeout', 'aborted'].map(key => [key, metricOf(wire.status![key])])) : undefined
  return {
    ...head(wire, 'qa'),
    metrics: {
      questions: metricOf(wire.questions),
      successRate: metricOf(wire.successRate, 100),
      p95Ms: metricOf(wire.p95Ms),
      ...(wire.p50Ms && { p50Ms: metricOf(wire.p50Ms) }),
      ...(outcomes && { outcomes }),
      ...(wire.missedShare && { retrievedZeroRate: metricOf(wire.missedShare, 100) }),
    } as NonNullable<QaMetrics['metrics']>,
    ...(wire.pace && { pace: wire.pace }),
    ...(wire.paceAlert && { paceAlert: wire.paceAlert }),
  }
}

export function normalizeUsers(wire: UsersWire): UsersMetrics {
  return { ...head(wire, 'users'), metrics: { activeAccounts: { value: wire.activeAccounts.value, previous: wire.activeAccounts.previous } } }
}

export function normalizeGroup(wire: GroupWire): GroupMetrics {
  return { ...head(wire, 'group'), metrics: { answers: metricOf(wire.answered) } }
}

/** The Worker's `ops` body carries report and mail counts, not the three overview numbers, so the overview says the source is missing. */
export function normalizeOps(wire: OpsWire): OpsMetrics {
  return { ...head(wire, 'ops'), empty: { kind: 'source-missing', since: null, issue: null }, metrics: null }
}

export function emptyCopy(empty: MetricsEmpty): string {
  if (empty.kind === 'zero') return '这个区间内是 0。'
  if (empty.kind === 'before-recording') return empty.since ? `功能上线前没有记录，${empty.since} 起才开始记。` : '功能上线前没有记录。'
  return empty.issue ? `数据源还没有写入（#${empty.issue}）。` : '数据源还没有写入。'
}

function trimNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

/** One side of the interval table. A rate includes `%` so 本期 and 上期 match; a missing number is a bare `—`. A count keeps grouped digits on 本期 and the plain number on 上期. */
export function comparisonCell(value: number | null, mode: 'count' | 'points', side: 'current' | 'previous'): string {
  if (value == null) return '—'
  if (mode === 'points') return `${value}%`
  return side === 'current' ? value.toLocaleString('zh-CN') : String(value)
}

/** `count` is a percent change. `points` is a difference of percentage points. */
export function deltaText(metric: MetricNumber, mode: 'count' | 'points'): string {
  if (metric.value == null || metric.previous == null) return '上期没有记录'
  if (mode === 'points') {
    const diff = metric.value - metric.previous
    return `${diff > 0 ? '+' : ''}${trimNumber(diff)} 个百分点`
  }
  if (metric.previous === 0) return metric.value === 0 ? '持平' : '上期为 0'
  const pct = ((metric.value - metric.previous) / metric.previous) * 100
  return `${pct > 0 ? '+' : ''}${trimNumber(pct)}%`
}

export type Attention = { id: string; text: string }

/** Fixed rules from #1091. A missing number does not fire. A drop of exactly 5 points does not fire; a P95 rise of exactly 50% does. */
export function attentionItems(input: {
  successRate?: MetricNumber | null
  p95Ms?: MetricNumber | null
  reportWindow?: 'ok' | 'abnormal' | null
  crawler5xx?: number | null
  feedbackBacklog?: number | null
  /** #1332: from the qa section. Not part of the "no data" rules: an old Worker simply does not send it. */
  paceAlert?: PaceAlert | null
}): Attention[] {
  const items: Attention[] = []
  const rate = input.successRate
  if (rate?.value != null && rate.previous != null && rate.previous - rate.value > SUCCESS_DROP_POINTS) {
    items.push({ id: 'success-rate', text: `成功率比上一个等长区间低了 ${trimNumber(rate.previous - rate.value)} 个百分点。` })
  }
  const p95 = input.p95Ms
  if (p95?.value != null && p95.previous != null && p95.previous > 0 && p95.value >= p95.previous * P95_RISE) {
    items.push({ id: 'p95', text: '回答耗时 P95 比上一个等长区间高出 50% 或更多。' })
  }
  const pace = input.paceAlert
  if (pace?.fired) items.push({ id: 'pace', text: `网页问夹夹 90% 耗时连续 ${pace.days} 天超过 ${Math.round(pace.thresholdMs / 1000)} 秒${pace.lastDay ? `（最近一次到 ${pace.lastDay}）` : ''}。` })
  if (input.reportWindow === 'abnormal') items.push({ id: 'report', text: '报告窗口异常。' })
  if (input.crawler5xx != null && input.crawler5xx > 0) items.push({ id: 'crawler', text: `爬虫出现 ${input.crawler5xx} 次 5xx。` })
  if (input.feedbackBacklog != null && input.feedbackBacklog > 0) items.push({ id: 'feedback', text: `反馈积压 ${input.feedbackBacklog} 条。` })
  return items
}

const ATTENTION_RULES: [Exclude<keyof Parameters<typeof attentionItems>[0], 'paceAlert'>, string][] = [
  ['successRate', '成功率下降'], ['p95Ms', '回答耗时 P95'], ['reportWindow', '报告窗口异常'], ['crawler5xx', '爬虫 5xx'], ['feedbackBacklog', '反馈积压'],
]

/** Rules that cannot be judged because their number is missing. They are not "not triggered". */
export function attentionNoData(input: Parameters<typeof attentionItems>[0]): Attention[] {
  return ATTENTION_RULES.flatMap(([key, label]) => {
    const raw = input[key]
    const missing = raw == null || (typeof raw === 'object' && (raw.value == null || raw.previous == null))
    return missing ? [{ id: key, text: `${label}：暂无数据` }] : []
  })
}

/** A text cell that a spreadsheet would read as a formula gets a leading ' so it stays text (CSV injection). Numbers are left alone. */
export function csvCell(value: string | number | null): string {
  if (value == null) return ''
  const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** UTF-8 CSV with a BOM so a spreadsheet keeps the Chinese header. */
export function toCsv(headers: string[], rows: (string | number | null)[][]): string {
  return `\uFEFF${[headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}`
}

export function downloadCsv(filename: string, text: string) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' })
  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  link.click()
  URL.revokeObjectURL(href)
}
