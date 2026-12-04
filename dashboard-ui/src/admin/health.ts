// 「系统健康」(#1098). The page uses the #1091 envelope (`section`, range, `empty`).
// Field names are fixed as part of the API contract.
// Only the fields below are kept. Group ids, account ids and message text are dropped.

import { isDay } from './melbourne-time.ts'
import { toCsv, type MetricNumber, type MetricsEmpty } from './metrics-client.ts'

export type TrendPoint = { day: string; failed: number; timeout: number; fallback: number | null }
export type TrendSide = {
  failed: MetricNumber
  timeout: MetricNumber
  fallback: MetricNumber | null
  daily: TrendPoint[]
  empty: MetricsEmpty | null
}
export type HealthAlerts = { ingestFailures: MetricNumber; mentionOpen: MetricNumber; empty: MetricsEmpty | null }
export type HealthMetrics = {
  section: 'health'
  from: string
  to: string
  previousFrom: string
  previousTo: string
  asOf: string
  empty: MetricsEmpty | null
  metrics: { web: TrendSide; group: TrendSide; alerts: HealthAlerts } | null
}
export type Delivery = 'none' | 'sending' | 'sent' | 'failed' | 'unknown'
export type ReportWindow = {
  kind: 'daily' | 'weekly'
  from: string
  to: string
  status: string
  reason: string | null
  published: boolean
  delivery: Delivery
}
export type HealthOps = {
  section: 'ops'
  from: string
  to: string
  previousFrom: string
  previousTo: string
  asOf: string
  empty: MetricsEmpty | null
  metrics: {
    reportWindow: 'ok' | 'abnormal'
    crawler5xx: MetricNumber
    feedbackBacklog: MetricNumber
    windows: ReportWindow[]
    /** Counts only, when the Worker sends run totals but no per-window rows. */
    runs?: { total: number; published: number; abnormal: number }
    previousWindows: number | null
    previousAbnormal: number | null
    previousPublished: number | null
    mail: { failed: MetricNumber; sent: MetricNumber; sending: MetricNumber; empty: MetricsEmpty | null }
    quarantine: { count: MetricNumber; empty: MetricsEmpty | null }
  } | null
}

const TOKEN = /^[a-z0-9_]{1,64}$/
const BAD_STATUS = new Set([
  'failed', 'review_rejected', 'review_uncertain', 'not_public', 'no_recommendations',
  'no_group_context', 'no_public_sources', 'needs_reconciliation', 'disabled',
])
const STATUS_LABEL: Record<string, string> = {
  generating: '生成中',
  review_pending: '待审核',
  review_accepted: '审核通过',
  review_rejected: '审核未过',
  review_uncertain: '审核不确定',
  failed: '失败',
  not_public: '未公开',
  no_recommendations: '没有可推荐的来源',
  no_group_context: '没有群上下文',
  no_public_sources: '没有公开来源',
  needs_reconciliation: '需要对齐',
  disabled: '已停用',
  sent: '已发送',
}
const REASON_LABEL: Record<string, string> = {
  coverage_raw_incomplete: '覆盖不完整',
  historical_not_delivered: '历史未发送',
  report_not_public: '报告未公开',
  publication_withdrawn_before_send: '发送前已撤回',
}
const DELIVERY_LABEL: Record<Delivery, string> = {
  none: '还没有发送记录',
  sending: '发送中',
  sent: '已发送',
  failed: '发送失败',
  unknown: '发送结果不明',
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

function whole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000_000
}

function metric(value: unknown, allowNullValue: boolean): MetricNumber | null {
  if (!isRecord(value)) return null
  const valueOk = (allowNullValue && value.value === null) || whole(value.value)
  const previousOk = value.previous === null || whole(value.previous)
  if (!valueOk || !previousOk) return null
  return { value: value.value as number | null, previous: value.previous as number | null }
}

function emptyOf(value: unknown): MetricsEmpty | null | false {
  if (value === undefined || value === null) return null
  if (!isRecord(value)) return false
  if (value.kind !== 'zero' && value.kind !== 'before-recording' && value.kind !== 'source-missing') return false
  if (!(value.since === null || (typeof value.since === 'string' && isDay(value.since)))) return false
  if (!(value.issue === null || (typeof value.issue === 'string' && /^\d{1,6}$/.test(value.issue)))) return false
  return { kind: value.kind, since: value.since, issue: value.issue }
}

function period<S extends 'health' | 'ops'>(value: Record<string, unknown>, section: S) {
  if (value.section !== section) return null
  const { from, to, previousFrom, previousTo } = value
  if (typeof from !== 'string' || typeof to !== 'string' || typeof previousFrom !== 'string' || typeof previousTo !== 'string') return null
  if (!isDay(from) || !isDay(to) || !isDay(previousFrom) || !isDay(previousTo)) return null
  if (from > to || previousFrom > previousTo) return null
  if (typeof value.asOf !== 'string' || value.asOf.length > 40 || Number.isNaN(Date.parse(value.asOf))) return null
  const empty = emptyOf(value.empty)
  if (empty === false) return null
  return { section, from, to, previousFrom, previousTo, asOf: value.asOf, empty }
}

function side(value: unknown): TrendSide | null {
  if (!isRecord(value)) return null
  const empty = emptyOf(value.empty)
  if (empty === false) return null
  const failed = metric(value.failed, empty !== null)
  const timeout = metric(value.timeout, empty !== null)
  if (!failed || !timeout) return null
  if (empty === null && (failed.value === null || timeout.value === null)) return null
  let fallback: MetricNumber | null = null
  if (value.fallback !== null && value.fallback !== undefined) {
    fallback = metric(value.fallback, true)
    if (!fallback) return null
  }
  const fallbackMissing = !fallback || fallback.value === null
  if (!Array.isArray(value.daily) || value.daily.length > 400) return null
  const seen = new Set<string>()
  const daily: TrendPoint[] = []
  for (const row of value.daily) {
    if (!isRecord(row) || !isDay(String(row.day)) || seen.has(String(row.day)) || !whole(row.failed) || !whole(row.timeout)) return null
    seen.add(String(row.day))
    if (fallbackMissing) {
      if (row.fallback !== null && row.fallback !== undefined) return null
      daily.push({ day: String(row.day), failed: row.failed, timeout: row.timeout, fallback: null })
    } else {
      if (!whole(row.fallback)) return null
      daily.push({ day: String(row.day), failed: row.failed, timeout: row.timeout, fallback: row.fallback as number })
    }
  }
  daily.sort((a, b) => a.day.localeCompare(b.day))
  return { failed, timeout, fallback, daily, empty }
}

export function parseHealth(value: unknown): HealthMetrics | null {
  if (!isRecord(value)) return null
  const range = period(value, 'health')
  if (!range) return null
  if (value.metrics === null) return range.empty ? { ...range, metrics: null } : null
  if (!isRecord(value.metrics)) return null
  const web = side(value.metrics.web)
  const group = side(value.metrics.group)
  const alerts = value.metrics.alerts
  if (!web || !group || !isRecord(alerts)) return null
  const alertsEmpty = emptyOf(alerts.empty)
  const ingestFailures = metric(alerts.ingestFailures, alertsEmpty !== null)
  const mentionOpen = metric(alerts.mentionOpen, alertsEmpty !== null)
  if (alertsEmpty === false || !ingestFailures || !mentionOpen) return null
  if (alertsEmpty === null && (ingestFailures.value === null || mentionOpen.value === null)) return null
  return { ...range, metrics: { web, group, alerts: { ingestFailures, mentionOpen, empty: alertsEmpty } } }
}

const DELIVERIES = new Set<string>(['none', 'sending', 'sent', 'failed', 'unknown'])
function isDelivery(value: unknown): value is Delivery {
  return typeof value === 'string' && DELIVERIES.has(value)
}

function optionalCount(value: unknown): number | null | false {
  if (value === undefined || value === null) return null
  return whole(value) ? value : false
}

export function parseOps(value: unknown): HealthOps | null {
  if (!isRecord(value)) return null
  const range = period(value, 'ops')
  if (!range) return null
  if (value.metrics === null) return range.empty ? { ...range, metrics: null } : null
  if (!isRecord(value.metrics)) return null
  const metrics = value.metrics
  if (metrics.reportWindow !== 'ok' && metrics.reportWindow !== 'abnormal') return null
  const crawler5xx = metric(metrics.crawler5xx, false)
  const feedbackBacklog = metric(metrics.feedbackBacklog, false)
  const previousWindows = optionalCount(metrics.previousWindows)
  const previousAbnormal = optionalCount(metrics.previousAbnormal)
  const previousPublished = optionalCount(metrics.previousPublished)
  if (!crawler5xx || !feedbackBacklog || crawler5xx.value === null || feedbackBacklog.value === null) return null
  if (previousWindows === false || previousAbnormal === false || previousPublished === false) return null
  if (!Array.isArray(metrics.windows) || metrics.windows.length > 120) return null
  const windows: ReportWindow[] = []
  for (const row of metrics.windows) {
    if (!isRecord(row) || (row.kind !== 'daily' && row.kind !== 'weekly')) return null
    const from = row.from
    const to = row.to
    const reason = row.reason
    if (typeof from !== 'string' || typeof to !== 'string' || !isDay(from) || !isDay(to) || from > to) return null
    if (typeof row.status !== 'string' || !TOKEN.test(row.status)) return null
    if (reason !== null && (typeof reason !== 'string' || !TOKEN.test(reason))) return null
    const delivery = row.delivery
    if (typeof row.published !== 'boolean' || !isDelivery(delivery)) return null
    windows.push({
      kind: row.kind, from, to, status: row.status,
      reason, published: row.published, delivery,
    })
  }
  const mail = metrics.mail
  const quarantine = metrics.quarantine
  if (!isRecord(mail) || !isRecord(quarantine)) return null
  const mailEmpty = emptyOf(mail.empty)
  const quarantineEmpty = emptyOf(quarantine.empty)
  const failed = metric(mail.failed, mailEmpty !== null)
  const sent = metric(mail.sent, mailEmpty !== null)
  const sending = metric(mail.sending, mailEmpty !== null)
  const count = metric(quarantine.count, quarantineEmpty !== null)
  if (mailEmpty === false || quarantineEmpty === false || !failed || !sent || !sending || !count) return null
  if (mailEmpty === null && (failed.value === null || sent.value === null || sending.value === null)) return null
  if (quarantineEmpty === null && count.value === null) return null
  return {
    ...range,
    metrics: {
      reportWindow: metrics.reportWindow, crawler5xx, feedbackBacklog, windows,
      previousWindows, previousAbnormal, previousPublished,
      mail: { failed, sent, sending, empty: mailEmpty },
      quarantine: { count, empty: quarantineEmpty },
    },
  }
}

export const isHealthMetrics = (value: unknown): value is HealthMetrics => parseHealth(value) !== null
export const isHealthOps = (value: unknown): value is HealthOps => parseOps(value) !== null

export function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status
}

export function reasonLabel(reason: string | null): string {
  if (!reason) return '无'
  return REASON_LABEL[reason] ?? reason
}

export function deliveryLabel(delivery: Delivery): string {
  return DELIVERY_LABEL[delivery]
}

export function windowAbnormal(row: ReportWindow): boolean {
  return BAD_STATUS.has(row.status) || row.delivery === 'failed' || row.delivery === 'unknown'
}

function note(empty: MetricsEmpty | null): string {
  if (!empty) return ''
  if (empty.kind === 'zero') return '区间内是 0'
  if (empty.kind === 'before-recording') return '功能上线前没有记录'
  return empty.issue ? `数据源还没有写入 #${empty.issue}` : '数据源还没有写入'
}

export function trendCsv(health: HealthMetrics): string {
  const rows: (string | number | null)[][] = []
  const metrics = health.metrics
  if (!metrics) return toCsv(['端', '日期', '失败', '超时', '备用切换', '说明'], [[null, null, null, null, null, note(health.empty)]])
  for (const [label, part] of [['网页', metrics.web], ['群聊', metrics.group]] as const) {
    const why = note(part.empty)
    if (why) {
      rows.push([label, null, null, null, null, why])
      continue
    }
    if (!part.daily.length) {
      rows.push([label, null, part.failed.value, part.timeout.value, part.fallback?.value ?? null, '没有按日拆分'])
      continue
    }
    for (const point of part.daily) rows.push([label, point.day, point.failed, point.timeout, point.fallback, ''])
  }
  return toCsv(['端', '日期', '失败', '超时', '备用切换', '说明'], rows)
}

export function alertsCsv(health: HealthMetrics): string {
  const alerts = health.metrics?.alerts
  if (!alerts || alerts.empty || health.empty) return toCsv(['说明'], [[note(alerts?.empty ?? health.empty)]])
  return toCsv(['指标', '本期', '上期'], [
    ['接入失败', alerts.ingestFailures.value, alerts.ingestFailures.previous],
    ['提及告警', alerts.mentionOpen.value, alerts.mentionOpen.previous],
  ])
}

export function reportsCsv(ops: HealthOps): string {
  const metrics = ops.metrics
  if (!metrics || ops.empty) return toCsv(['说明'], [[note(ops.empty)]])
  if (!metrics.windows.length && metrics.runs) {
    return toCsv(['指标', '本期', '上期'], [
      ['报告窗口', metrics.runs.total, metrics.previousWindows ?? ''],
      ['需要查看', metrics.runs.abnormal, metrics.previousAbnormal ?? ''],
      ['已发布', metrics.runs.published, metrics.previousPublished ?? ''],
    ])
  }
  return toCsv(['类型', '起', '止', '状态', '原因', '发布', '发送'], metrics.windows.map(row => [
    row.kind === 'daily' ? '日报' : '周报', row.from, row.to, statusLabel(row.status), reasonLabel(row.reason),
    row.published ? '已发布' : '未发布', deliveryLabel(row.delivery),
  ]))
}

export function mailCsv(ops: HealthOps): string {
  const mail = ops.metrics?.mail
  if (!mail || mail.empty || ops.empty) return toCsv(['说明'], [[note(mail?.empty ?? ops.empty)]])
  return toCsv(['指标', '本期', '上期'], [
    ['发送失败', mail.failed.value, mail.failed.previous],
    ['已发送', mail.sent.value, mail.sent.previous],
    ['发送中', mail.sending.value, mail.sending.previous],
  ])
}

export function quarantineCsv(ops: HealthOps): string {
  const quarantine = ops.metrics?.quarantine
  if (!quarantine || quarantine.empty || ops.empty) return toCsv(['说明'], [[note(quarantine?.empty ?? ops.empty)]])
  return toCsv(['指标', '本期', '上期'], [['新隔离', quarantine.count.value, quarantine.count.previous]])
}
