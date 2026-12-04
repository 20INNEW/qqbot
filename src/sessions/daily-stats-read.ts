import type { SqlDb } from '../db/sql.js';
import { readDailyRows, type DailyRow } from './daily-stats-row.js';

/**
 * /api/stats from session_daily_stats_by_group (#704, #1275): the origin route and the Worker's admin-content route both answer
 * through here, so the two give the same body. A request reads one row per day in range, never a message.
 * No Node-only imports: the Worker loads this.
 */

/** Whether the chart's empty range is a quiet window or a summary that was never written (#1083, #887). */
export type Rollup = 'ok' | 'empty' | 'unproduced';

export interface DailyStatsResult {
  from: string;
  to: string;
  dailyTrend: Array<{ date: string; user: number; bot: number }>;
  totalUser: number;
  totalBot: number;
  activeSpeakers: number;
  hotTopics: Array<{ sample: string; count: number }>;
  generatedAt?: string;
  /** Latest stored day, set when the trend is empty so the admin chart can name it. The last trend day otherwise. */
  latestDay?: string | null;
  rollup?: Rollup;
}

/** Same values as src/dashboard/store.ts (STATS_DEFAULT_DAYS, STATS_MAX_CLUSTERS, STORAGE_TIME_ZONE); a test pins them. */
export const DEFAULT_DAYS = 30;
export const MAX_CLUSTERS = 400;
export const DAY_ZONE = 'Australia/Melbourne';
const OPEN_END = '9999-12-31';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const dayOf = (at: number): string | undefined =>
  Number.isFinite(at) ? new Intl.DateTimeFormat('en-CA', { timeZone: DAY_ZONE }).format(new Date(at)) : undefined;

/** A bound is a day, or a timestamp taken as its Melbourne day. */
function boundDay(b: string | undefined): string | undefined {
  if (!b) return undefined;
  return DAY.test(b) ? b : dayOf(Date.parse(b));
}

/** The days a request covers. Default: the last DEFAULT_DAYS days (#693). Bounds are whole days. */
export function statsRange(opts: { from?: string; to?: string }, now: number): { from: string; to: string } {
  return { from: boundDay(opts.from) ?? dayOf(now - DEFAULT_DAYS * 86_400_000)!, to: boundDay(opts.to) ?? OPEN_END };
}

interface Cluster { tokens: Set<string>; count: number; sample: string }

/** The overlap rule of placeInClusters (src/dashboard/store.ts), for a stored cluster that stands for `count` messages. */
function mergeCluster(clusters: Cluster[], tokens: Set<string>, sample: string, count: number): void {
  let best: Cluster | undefined, bestRatio = 0;
  for (const c of clusters) {
    let overlap = 0;
    for (const t of tokens) if (c.tokens.has(t)) overlap++;
    const ratio = overlap / Math.max(1, Math.min(tokens.size, c.tokens.size));
    if (ratio > bestRatio) { bestRatio = ratio; best = c; }
  }
  if (best && bestRatio >= 0.5) {
    best.count += count;
    for (const t of tokens) best.tokens.add(t);
  } else if (clusters.length < MAX_CLUSTERS) clusters.push({ tokens, count, sample });
}

/** The days of `rows` (one row per group per day, oldest first), each day's groups added up. A row with no message is dropped. */
function sumDays(rows: DailyRow[]): Array<{ day: string; user: number; bot: number; minT: string; maxT: string }> {
  const byDay = new Map<string, { day: string; user: number; bot: number; minT: string; maxT: string }>();
  for (const r of rows) {
    if (r.userCount + r.botCount <= 0) continue;
    const d = byDay.get(r.day);
    if (!d) byDay.set(r.day, { day: r.day, user: r.userCount, bot: r.botCount, minT: r.minT, maxT: r.maxT });
    else {
      d.user += r.userCount;
      d.bot += r.botCount;
      if (r.minT < d.minT) d.minT = r.minT;
      if (r.maxT > d.maxT) d.maxT = r.maxT;
    }
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * The stats body from rows, oldest day first. A day's groups are added up (#1275): never the larger row alone.
 * Speakers are pseudonyms shared across groups, so the distinct count is over the union.
 */
export function statsFromRows(rows: DailyRow[], opts: { from?: string; to?: string }, now: number): DailyStatsResult {
  const days = sumDays(rows);
  const speakers = new Set<string>();
  const merged: Cluster[] = [];
  for (const r of rows) {
    if (r.userCount + r.botCount <= 0) continue;
    for (const s of r.speakers) speakers.add(s);
    for (const t of r.topics) mergeCluster(merged, new Set(t.tokens), t.sample, t.count);
  }
  return {
    from: opts.from ?? days[0]?.minT ?? '',
    to: opts.to ?? days[days.length - 1]?.maxT ?? '',
    dailyTrend: days.map((d) => ({ date: d.day, user: d.user, bot: d.bot })),
    totalUser: days.reduce((n, d) => n + d.user, 0),
    totalBot: days.reduce((n, d) => n + d.bot, 0),
    activeSpeakers: speakers.size,
    hotTopics: merged.filter((c) => c.count >= 3).sort((a, b) => b.count - a.count).slice(0, 10).map((c) => ({ sample: c.sample, count: c.count })),
    generatedAt: new Date(now).toISOString(),
  };
}

/** One indexed row: the newest stored day. Only asked when the range itself drew no trend. */
const LATEST_DAY_SQL = 'SELECT day FROM session_daily_stats_by_group ORDER BY day DESC LIMIT 1';

/** An empty trend is `empty` when a stored day already covers the window, otherwise `unproduced`. */
export function rollupOf(trendLength: number, latestDay: string | null, rangeFrom: string): Rollup {
  if (trendLength > 0) return 'ok';
  if (!latestDay || latestDay < rangeFrom) return 'unproduced';
  return 'empty';
}

/**
 * One primary-key range query on session_daily_stats_by_group. A second indexed read (the newest day) happens
 * only when that range has no trend, so the admin chart can tell a quiet window from a missing writer (#1083).
 */
export async function readDailyStats(sql: SqlDb, opts: { from?: string; to?: string }, now: number): Promise<DailyStatsResult> {
  const range = statsRange(opts, now);
  const body = statsFromRows(await readDailyRows(sql, range.from, range.to), opts, now);
  if (body.dailyTrend.length) return { ...body, latestDay: body.dailyTrend[body.dailyTrend.length - 1].date, rollup: 'ok' };
  const latest = await sql.prepare(LATEST_DAY_SQL).first<{ day?: string }>();
  const latestDay = typeof latest?.day === 'string' ? latest.day : null;
  return { ...body, latestDay, rollup: rollupOf(0, latestDay, range.from) };
}
