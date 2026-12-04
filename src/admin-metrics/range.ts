import type { SqlValue } from '../db/sql.js';
import { addDays, instantAt, localTimeIn } from '../report-calendar.js';

/**
 * Admin metrics calendar (#1087). Request dates are Melbourne days. Turn rows store `day` as the
 * UTC date of `at`, so a query filters `at` to the Melbourne window and `day` to the UTC dates
 * that window covers. The `day` predicate is what lets SQLite use (day, status).
 */
export const METRICS_ZONE = 'Australia/Melbourne';
export const MAX_DAYS = 366;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const SECTION = /^[a-z]{1,20}$/;

export interface Bounds {
  /** Inclusive ISO instant, Melbourne midnight of `from`. */
  start: string;
  /** Exclusive ISO instant, Melbourne midnight after `to`. */
  end: string;
  /** UTC date of `start`, inclusive. Matches the stored `day` column. */
  dayFrom: string;
  /** UTC date of the last instant inside the window, inclusive. */
  dayTo: string;
}

export interface MetricRange {
  now: number;
  zone: typeof METRICS_ZONE;
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
  current: Bounds;
  previous: Bounds;
}

export type ParseResult = { ok: true; section: string; range: MetricRange } | { ok: false; error: string };

/** `day` is the index prefix; `at` is the Melbourne window. Both are required. */
export const INDEXED_AT = 'day >= ? AND day <= ? AND at >= ? AND at < ?';

export function indexedParams(bounds: Bounds): SqlValue[] {
  return [bounds.dayFrom, bounds.dayTo, bounds.start, bounds.end];
}

export function inclusiveDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

export function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; days.length < MAX_DAYS; day = addDays(day, 1)) {
    days.push(day);
    if (day === to) break;
  }
  return days;
}

function calendarDay(value: string): boolean {
  const match = DAY.exec(value);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function boundsOf(from: string, to: string): Bounds {
  const start = instantAt(from, '00:00', METRICS_ZONE);
  const end = instantAt(addDays(to, 1), '00:00', METRICS_ZONE);
  return { start, end, dayFrom: start.slice(0, 10), dayTo: new Date(Date.parse(end) - 1).toISOString().slice(0, 10) };
}

export function previousDates(from: string, to: string): { from: string; to: string } {
  const days = inclusiveDays(from, to);
  const toDate = addDays(from, -1);
  return { from: addDays(toDate, -(days - 1)), to: toDate };
}

/** Whole hours Melbourne is ahead of UTC at `ms` (10 or 11). */
export function offsetHoursAt(ms: number): number {
  const local = localTimeIn(new Date(ms).toISOString(), METRICS_ZONE).replace(' ', 'T') + 'Z';
  return Math.round((Date.parse(local) - ms) / 3_600_000);
}

export interface OffsetSlice {
  start: string;
  end: string;
  /** SQLite datetime modifier, bound as a parameter so the statement text stays stable. */
  modifier: string;
}

/**
 * Pieces of [start, end) with one Melbourne offset each. A week is one piece; a window that
 * crosses the DST change is two. The daily series runs the same statement once per piece.
 */
export function offsetSlices(startIso: string, endIso: string): OffsetSlice[] {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!(end > start)) return [];
  const slices: OffsetSlice[] = [];
  let cursor = start;
  let hours = offsetHoursAt(cursor);
  const step = 30 * 60_000;
  for (let t = start + step; t < end; t += step) {
    if (offsetHoursAt(t) === hours) continue;
    let lo = t - step;
    let hi = t;
    while (hi - lo > 60_000) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (offsetHoursAt(mid) === hours) lo = mid;
      else hi = mid;
    }
    slices.push({ start: new Date(cursor).toISOString(), end: new Date(hi).toISOString(), modifier: `+${hours} hours` });
    cursor = hi;
    hours = offsetHoursAt(hi);
  }
  slices.push({ start: new Date(cursor).toISOString(), end: new Date(end).toISOString(), modifier: `+${hours} hours` });
  return slices;
}

/** UTC dates a slice covers. Used as the (day) index bounds for that slice. */
export function daySpan(startIso: string, endIso: string): { dayFrom: string; dayTo: string } {
  return { dayFrom: startIso.slice(0, 10), dayTo: new Date(Date.parse(endIso) - 1).toISOString().slice(0, 10) };
}

export function parseMetricQuery(params: URLSearchParams, now: number): ParseResult {
  const section = params.get('section')?.trim() ?? '';
  if (!section) return { ok: false, error: '缺少 section' };
  if (!SECTION.test(section)) return { ok: false, error: '未知的 section' };
  const from = params.get('from')?.trim() ?? '';
  const to = params.get('to')?.trim() ?? '';
  if (!from || !to) return { ok: false, error: '缺少 from 或 to' };
  if (!calendarDay(from) || !calendarDay(to)) return { ok: false, error: '日期应为 YYYY-MM-DD' };
  if (from > to) return { ok: false, error: 'from 晚于 to' };
  if (inclusiveDays(from, to) > MAX_DAYS) return { ok: false, error: `区间最长 ${MAX_DAYS} 天` };
  const previous = previousDates(from, to);
  return {
    ok: true,
    section,
    range: {
      now, zone: METRICS_ZONE, from, to,
      previousFrom: previous.from, previousTo: previous.to,
      current: boundsOf(from, to), previous: boundsOf(previous.from, previous.to),
    },
  };
}
