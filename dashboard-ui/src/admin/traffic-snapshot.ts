/** Read shape for GET /api/admin/analytics-snapshot?from=&to= (#1092, #1099, #1215).
 * The Worker sends `{ timeZone, from, to, asOf, items }`, one item per written Melbourne day, with the
 * source kinds and top pages inside `items[].json` (src/analytics/snapshot.ts, snapshotFromSummary).
 * `normalizeSnapshot` turns that into the days the cards sum. The tab does not reclassify referrers: the
 * snapshot already buckets a session's first page view into the kinds below.
 */
import { isDay } from './melbourne-time.ts'

/** The kinds src/analytics/umami-summary.ts writes. `QQ` is a source name here, not a number. */
export const SOURCE_BUCKETS = ['搜索引擎', 'AI 搜索', 'QQ', '其他外链', '直接'] as const
export type SourceBucket = (typeof SOURCE_BUCKETS)[number]

/** Site path only: no query, no host, no address-looking characters. */
const PATH = /^\/[A-Za-z0-9._~/-]{0,499}$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

export interface SnapshotPage { path: string; views: number }
export interface SnapshotDay {
  day: string
  sources: { byKind: Partial<Record<SourceBucket, number>> }
  pages: SnapshotPage[]
}
export interface AnalyticsSnapshot {
  /** First day with a snapshot row inside the asked range. null when nothing has been written. */
  since: string | null
  /** Latest snapshot day inside the asked range. */
  through: string | null
  days: SnapshotDay[]
}
/** The body as the Worker sends it. */
export interface SnapshotWire {
  timeZone: string
  from: string
  to: string
  asOf: string | null
  items: { day: string; json: Record<string, unknown> }[]
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000_000

function isSnapshotItem(value: unknown): boolean {
  if (!isRecord(value) || typeof value.day !== 'string' || !isDay(value.day) || !isRecord(value.json)) return false
  const { sources, topPages } = value.json
  if (sources !== undefined) {
    if (!isRecord(sources) || !isRecord(sources.byKind)) return false
    // A kind this tab does not know is left out when summing; a count that is not a count is not a snapshot.
    if (!Object.values(sources.byKind).every(isCount)) return false
  }
  return topPages === undefined || (Array.isArray(topPages) && topPages.every(page => isRecord(page) && typeof page.path === 'string' && isCount(page.count)))
}

export function isAnalyticsSnapshot(value: unknown): value is SnapshotWire {
  if (!isRecord(value) || !Array.isArray(value.items) || !value.items.every(isSnapshotItem)) return false
  if (typeof value.from !== 'string' || !isDay(value.from) || typeof value.to !== 'string' || !isDay(value.to)) return false
  return value.asOf === null || (typeof value.asOf === 'string' && isDay(value.asOf))
}

/** A page whose path is not a plain site path is dropped from the list, not shown. */
export function normalizeSnapshot(wire: SnapshotWire): AnalyticsSnapshot {
  const days: SnapshotDay[] = wire.items.map(item => {
    const byKind: Partial<Record<SourceBucket, number>> = {}
    const kinds = (item.json.sources as { byKind: Record<string, number> } | undefined)?.byKind ?? {}
    for (const bucket of SOURCE_BUCKETS) if (bucket in kinds) byKind[bucket] = kinds[bucket]
    const pages = ((item.json.topPages as { path: string; count: number }[] | undefined) ?? [])
      .filter(page => PATH.test(page.path)).map(page => ({ path: page.path, views: page.count }))
    return { day: item.day, sources: { byKind }, pages }
  }).sort((a, b) => a.day.localeCompare(b.day))
  return { since: days[0]?.day ?? null, through: days.at(-1)?.day ?? null, days }
}

/** Continuous digits long enough to be a QQ number or phone. Paths stay, the run does not. */
export function redactPath(path: string): string {
  return path.replace(/\d{5,}/g, '[已隐藏]')
}

export interface SourceTotals { byKind: Record<SourceBucket, number>; total: number }

/** Days outside [from, to] are ignored. Pages are the top 10 paths in that window. */
export function summarizeSnapshot(body: AnalyticsSnapshot, from: string, to: string): { sources: SourceTotals; pages: SnapshotPage[] } {
  const byKind = Object.fromEntries(SOURCE_BUCKETS.map(bucket => [bucket, 0])) as Record<SourceBucket, number>
  const pages = new Map<string, number>()
  for (const day of body.days) {
    if (day.day < from || day.day > to) continue
    for (const bucket of SOURCE_BUCKETS) byKind[bucket] += day.sources.byKind[bucket] ?? 0
    for (const page of day.pages) pages.set(page.path, (pages.get(page.path) ?? 0) + page.views)
  }
  const total = SOURCE_BUCKETS.reduce((sum, bucket) => sum + byKind[bucket], 0)
  const top = [...pages.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([path, views]) => ({ path, views }))
  return { sources: { byKind, total }, pages: top }
}

export type SnapshotAvailability = 'missing' | 'before' | 'ok'

/** `to` is the last Melbourne day the card asked for. */
export function snapshotAvailability(body: AnalyticsSnapshot, to: string): SnapshotAvailability {
  if (body.since === null || body.through === null) return 'missing'
  if (to < body.since) return 'before'
  return 'ok'
}

const share = (part: number, whole: number) => whole ? `${Math.round((part / whole) * 100)}%` : '0%'

export function sourceCsv(sources: SourceTotals): { headers: string[]; rows: string[][] } {
  return {
    headers: ['类别', '次数', '占比'],
    rows: SOURCE_BUCKETS.map(bucket => [bucket, String(sources.byKind[bucket]), share(sources.byKind[bucket], sources.total)]),
  }
}

export function pageCsv(pages: SnapshotPage[]): { headers: string[]; rows: string[][] } {
  return { headers: ['路径', '浏览'], rows: pages.map(page => [redactPath(page.path), String(page.views)]) }
}
