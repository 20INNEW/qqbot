/** Group and health tabs read what `GET /api/admin/metrics` really sends for `group`, `health` and `ops`
 * (src/admin-metrics/group.ts, health.ts, gateway/worker/admin-metrics-ops.js): flat bodies with
 * `previous: {from, to}` and per-metric `{ current, previous, ratio | points }`. `is*Wire` validates the
 * body; `normalize*` maps it to the model the cards draw. (#1215) */
import { head, isCompare, isWireHead, metricOf, type Compare, type WireHead } from './metrics-client.ts'
import { STATUSES, type AlertDetail, type GroupTabMetrics, type StatusCounts } from './group-metrics.ts'
import type { HealthMetrics, HealthOps, TrendSide } from './health.ts'

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const body = (value: unknown) => value as Record<string, unknown>
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000_000
const isCountCompare = (value: unknown): value is Compare & { current: number; previous: number } =>
  isRecord(value) && isCount(value.current) && isCount(value.previous)
const isDays = (value: unknown, keys: readonly string[]) =>
  Array.isArray(value) && value.length <= 400 && value.every(row => isRecord(row) && typeof row.day === 'string' && keys.every(key => isCount(row[key])))

const CODE = /^[a-z][a-z0-9_]{0,40}$/

export type GroupWire = WireHead & {
  turns: Compare; status: Record<string, Compare>; failures: Record<string, Compare>; fallback: Compare; toolCalls: Compare
  p50Ms: Compare; p95Ms: Compare; refusalHits: Compare
}
export type HealthWire = WireHead & {
  web: { failed: Compare; timeout: Compare; days: { day: string; failed: number; timeout: number }[] }
  group: { failed: Compare; timeout: Compare; fallback: Compare; days: { day: string; failed: number; timeout: number; fallback: number }[] }
  alerts: { groups: number; ingestFailures: number; ingestAlerted: number; mentionAlerted: number }
}
type Runs = { total: number; published: number; byStatus: Record<string, number>; previousTotal: number; previousPublished: number }
export type OpsDetailWire = WireHead & {
  reports: { runs: Runs; deliveries: { byState: Record<string, number>; previousByState: Record<string, number> } }
  mail: { deliveries: { byStatus: Record<string, number>; previousByStatus: Record<string, number> } }
}

export function isGroupWire(value: unknown): value is GroupWire {
  if (!isWireHead(value, 'group')) return false
  const wire = body(value)
  if (![wire.turns, wire.fallback, wire.toolCalls, wire.refusalHits].every(isCountCompare)) return false
  if (!isCompare(wire.p50Ms) || !isCompare(wire.p95Ms)) return false
  if (!isRecord(wire.status) || !STATUSES.every(status => isCountCompare((wire.status as Record<string, unknown>)[status]))) return false
  return isRecord(wire.failures) && Object.entries(wire.failures).every(([code, item]) => CODE.test(code) && !/\d{5}/.test(code) && isCountCompare(item))
}

export function isHealthWire(value: unknown): value is HealthWire {
  if (!isWireHead(value, 'health')) return false
  const { web, group, alerts } = body(value)
  if (!isRecord(web) || !isRecord(group) || !isRecord(alerts)) return false
  return isCountCompare(web.failed) && isCountCompare(web.timeout) && isDays(web.days, ['failed', 'timeout'])
    && isCountCompare(group.failed) && isCountCompare(group.timeout) && isCountCompare(group.fallback) && isDays(group.days, ['failed', 'timeout', 'fallback'])
    && ['groups', 'ingestFailures', 'ingestAlerted', 'mentionAlerted'].every(key => isCount(alerts[key]))
}

const isTally = (value: unknown) => isRecord(value) && Object.values(value).every(isCount)

export function isOpsDetailWire(value: unknown): value is OpsDetailWire {
  if (!isWireHead(value, 'ops')) return false
  const { reports, mail } = body(value)
  if (!isRecord(reports) || !isRecord(mail) || !isRecord(reports.runs) || !isRecord(reports.deliveries) || !isRecord(mail.deliveries)) return false
  const runs = reports.runs
  return isCount(runs.total) && isCount(runs.published) && isCount(runs.previousTotal) && isCount(runs.previousPublished) && isTally(runs.byStatus)
    && isTally(reports.deliveries.byState) && isTally(reports.deliveries.previousByState)
    && isTally(mail.deliveries.byStatus) && isTally(mail.deliveries.previousByStatus)
}

/** `alerts` comes from section=health: it is a snapshot of the groups' counters, so it has no previous range. */
export function normalizeGroupTab(wire: GroupWire, health: HealthWire['alerts'] | null): GroupTabMetrics {
  const byStatus = Object.fromEntries(STATUSES.map(status => [status, wire.status[status].current])) as StatusCounts
  const byFailure = Object.entries(wire.failures).filter(([, item]) => (item.current ?? 0) > 0).map(([code, item]) => ({ code, count: item.current as number }))
  const alerts: AlertDetail | null = health && {
    ingestAlerting: health.ingestAlerted, previous: null, ingestFailures: health.ingestFailures, mentionOpen: health.mentionAlerted,
  }
  const pace = (item: Compare) => item.current === null ? null : Math.round(item.current)
  return {
    from: wire.from, to: wire.to, previousFrom: wire.previous.from, previousTo: wire.previous.to, asOf: wire.asOf, empty: null,
    metrics: {
      answers: {
        value: wire.turns.current as number, previous: wire.turns.previous as number, byStatus, byFailure,
        fallback: wire.fallback.current as number, toolCalls: wire.toolCalls.current as number, p50ms: pace(wire.p50Ms), p95ms: pace(wire.p95Ms),
      },
      refusals: { value: wire.refusalHits.current as number, previous: wire.refusalHits.previous as number },
      alerts,
    },
  }
}

export function normalizeHealth(wire: HealthWire): HealthMetrics {
  const web: TrendSide = {
    failed: metricOf(wire.web.failed), timeout: metricOf(wire.web.timeout), fallback: null, empty: null,
    daily: wire.web.days.map(row => ({ day: row.day, failed: row.failed, timeout: row.timeout, fallback: null })),
  }
  const group: TrendSide = {
    failed: metricOf(wire.group.failed), timeout: metricOf(wire.group.timeout), fallback: metricOf(wire.group.fallback), empty: null,
    daily: wire.group.days.map(row => ({ day: row.day, failed: row.failed, timeout: row.timeout, fallback: row.fallback })),
  }
  return {
    ...head(wire, 'health'),
    metrics: {
      web, group,
      alerts: { ingestFailures: { value: wire.alerts.ingestFailures, previous: null }, mentionOpen: { value: wire.alerts.mentionAlerted, previous: null }, empty: null },
    },
  }
}

const BAD_RUN = new Set([
  'failed', 'review_rejected', 'review_uncertain', 'not_public', 'no_recommendations',
  'no_group_context', 'no_public_sources', 'needs_reconciliation', 'disabled',
])

/** The Worker's ops body has run and delivery counts, not per-window rows, crawler 5xx, feedback backlog or quarantine. Those say so instead of guessing. */
export function normalizeHealthOps(wire: OpsDetailWire): HealthOps {
  const { runs, deliveries } = wire.reports
  const mail = wire.mail.deliveries
  const abnormalRuns = Object.entries(runs.byStatus).reduce((sum, [status, n]) => sum + (BAD_RUN.has(status) ? n : 0), 0)
  const badDeliveries = (deliveries.byState.failed ?? 0) + (deliveries.byState.unknown ?? 0)
  const tally = (now: Record<string, number>, before: Record<string, number>, key: string) => ({ value: now[key] ?? 0, previous: before[key] ?? 0 })
  const missing = { kind: 'source-missing' as const, since: null, issue: null }
  const unknown = { value: null, previous: null }
  return {
    ...head(wire, 'ops'),
    metrics: {
      reportWindow: abnormalRuns + badDeliveries > 0 ? 'abnormal' : 'ok',
      crawler5xx: unknown, feedbackBacklog: unknown,
      windows: [], runs: { total: runs.total, published: runs.published, abnormal: abnormalRuns },
      previousWindows: runs.previousTotal, previousAbnormal: null, previousPublished: runs.previousPublished,
      mail: {
        failed: tally(mail.byStatus, mail.previousByStatus, 'failed'), sent: tally(mail.byStatus, mail.previousByStatus, 'sent'),
        sending: tally(mail.byStatus, mail.previousByStatus, 'sending'), empty: null,
      },
      quarantine: { count: unknown, empty: missing },
    },
  }
}
