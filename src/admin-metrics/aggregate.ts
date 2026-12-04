import type { SqlDb, SqlValue } from '../db/sql.js';
import { daySpan, eachDay, INDEXED_AT, offsetSlices, type Bounds } from './range.js';

export interface CountCompare {
  current: number;
  previous: number;
  /** (current - previous) / previous. Null when the previous value is 0. */
  ratio: number | null;
}

export interface RateCompare {
  current: number | null;
  previous: number | null;
  /** current - previous. Null when either side is null. */
  points: number | null;
}

export interface NullableCompare {
  current: number | null;
  previous: number | null;
  /** (current - previous) / previous. Null when previous is null or 0, or current is null. */
  ratio: number | null;
}

export function compareCount(current: number, previous: number): CountCompare {
  return { current, previous, ratio: previous === 0 ? null : (current - previous) / previous };
}

export function compareRate(current: number | null, previous: number | null): RateCompare {
  return { current, previous, points: current === null || previous === null ? null : current - previous };
}

export function compareNullable(current: number | null, previous: number | null): NullableCompare {
  return { current, previous, ratio: current === null || previous === null || previous === 0 ? null : (current - previous) / previous };
}

export function rate(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}

export function nullable(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'bigint' ? Number(value) : typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) throw new TypeError('admin metrics: bad number');
  return n;
}

export function countOf(value: unknown): number {
  return nullable(value) ?? 0;
}

export async function aggregate<T extends Record<string, SqlValue>>(sql: SqlDb, text: string, values: SqlValue[]): Promise<T> {
  const row = await sql.prepare(text).bind(...values).first<T>();
  if (!row) throw new Error('admin metrics: missing aggregate row');
  return row;
}

export type TurnTable = 'web_agent_turns' | 'group_agent_turns';

/**
 * Nearest-rank percentile of `ms` for one status: rank = ceil(p * n), 1-based, computed with
 * integer arithmetic. Empty input is null. `status` is equality so (day, status) matches fully.
 */
export async function percentiles(sql: SqlDb, table: TurnTable, bounds: Bounds, status: string): Promise<{ p50: number | null; p95: number | null }> {
  const row = await aggregate<{ p50: SqlValue; p95: SqlValue }>(sql,
    `WITH ranked AS (
      SELECT ms, ROW_NUMBER() OVER (ORDER BY ms) AS rn, COUNT(*) OVER () AS n
      FROM ${table}
      WHERE day >= ? AND day <= ? AND status = ? AND at >= ? AND at < ?
    )
    SELECT
      (SELECT ms FROM ranked WHERE rn = (n + 1) / 2) AS p50,
      (SELECT ms FROM ranked WHERE rn = (n * 95 + 99) / 100) AS p95`,
    [bounds.dayFrom, bounds.dayTo, status, bounds.start, bounds.end]);
  return { p50: nullable(row.p50), p95: nullable(row.p95) };
}

export interface DayRow { day: string; [key: string]: number | string }

/**
 * Counts per Melbourne day. `from`/`to` are the calendar days to return. The statement groups by
 * `datetime(at, modifier)`; the modifier is bound, and a DST change runs the same statement again.
 * A day the statement returns outside [from, to] is ignored. Missing days are zeros.
 */
export async function groupedDays(
  sql: SqlDb, table: TurnTable | 'refusal_hits', from: string, to: string, bounds: Bounds, select: string, keys: readonly string[],
): Promise<DayRow[]> {
  const merged = new Map<string, Record<string, number>>();
  const byAt = table === 'refusal_hits';
  for (const slice of offsetSlices(bounds.start, bounds.end)) {
    const span = daySpan(slice.start, slice.end);
    const where = byAt ? 'at >= ? AND at < ?' : INDEXED_AT;
    const params: SqlValue[] = byAt
      ? [slice.modifier, slice.start, slice.end, slice.modifier]
      : [slice.modifier, span.dayFrom, span.dayTo, slice.start, slice.end, slice.modifier];
    const rows = await sql.prepare(
      `SELECT substr(datetime(at, ?), 1, 10) AS melbourne_day, ${select} FROM ${table} WHERE ${where} GROUP BY substr(datetime(at, ?), 1, 10)`,
    ).bind(...params).all<Record<string, SqlValue>>();
    for (const row of rows) {
      const day = String(row.melbourne_day);
      if (day < from || day > to) continue;
      const prev = merged.get(day) ?? Object.fromEntries(keys.map(key => [key, 0]));
      for (const key of keys) prev[key] = (prev[key] ?? 0) + countOf(row[key]);
      merged.set(day, prev);
    }
  }
  return eachDay(from, to).map(day => {
    const row = merged.get(day);
    const out: DayRow = { day };
    for (const key of keys) out[key] = row?.[key] ?? 0;
    return out;
  });
}
