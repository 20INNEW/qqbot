import type { SqlDb, SqlValue } from '../db/sql.js';
import { countOf } from './aggregate.js';
import { daySpan, eachDay, INDEXED_AT, offsetSlices, type Bounds } from './range.js';

/**
 * Web 问夹夹 pace per day (#1332): median and 90th-percentile time, turns over 30 s, mean tool calls
 * and mean output tokens, over answered (`ok`) turns. Days are the same Melbourne days as the other
 * cards. Percentiles are nearest-rank, like aggregate.ts. A day with no answered turn has nulls.
 */
export interface PaceDay {
  day: string;
  turns: number;
  p50Ms: number | null;
  p90Ms: number | null;
  over30s: number;
  avgToolCalls: number | null;
  avgOutputTokens: number | null;
}

export const SLOW_TURN_MS = 30_000;
/** The admin note fires when the 90th percentile stays above this for this many days in a row. */
export const P90_ALERT_MS = 25_000;
export const P90_ALERT_DAYS = 2;

const nearestRank = (sorted: number[], p: number): number | null => sorted.length ? sorted[Math.max(0, Math.ceil(p * sorted.length / 100) - 1)] : null;
const mean = (values: number[]): number | null => values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length * 10) / 10 : null;

export async function paceDays(sql: SqlDb, from: string, to: string, bounds: Bounds): Promise<PaceDay[]> {
  const byDay = new Map<string, { ms: number[]; tools: number[]; out: number[] }>();
  for (const slice of offsetSlices(bounds.start, bounds.end)) {
    const span = daySpan(slice.start, slice.end);
    const params: SqlValue[] = [slice.modifier, span.dayFrom, span.dayTo, slice.start, slice.end];
    const rows = await sql.prepare(
      `SELECT substr(datetime(at, ?), 1, 10) AS melbourne_day, ms, tool_calls, output_tokens FROM web_agent_turns WHERE ${INDEXED_AT} AND status = 'ok'`,
    ).bind(...params).all<Record<string, SqlValue>>();
    for (const row of rows) {
      const day = String(row.melbourne_day);
      if (day < from || day > to) continue;
      const bucket = byDay.get(day) ?? { ms: [], tools: [], out: [] };
      bucket.ms.push(countOf(row.ms)); bucket.tools.push(countOf(row.tool_calls)); bucket.out.push(countOf(row.output_tokens));
      byDay.set(day, bucket);
    }
  }
  return eachDay(from, to).map(day => {
    const b = byDay.get(day);
    const ms = b ? [...b.ms].sort((x, y) => x - y) : [];
    return {
      day, turns: ms.length, p50Ms: nearestRank(ms, 50), p90Ms: nearestRank(ms, 90),
      over30s: ms.filter(v => v > SLOW_TURN_MS).length,
      avgToolCalls: b ? mean(b.tools) : null, avgOutputTokens: b ? mean(b.out) : null,
    };
  });
}

export interface PaceAlert { fired: boolean; thresholdMs: number; days: number; /** The last day of the latest run of adjacent over-threshold days, null when none. */ lastDay: string | null }

/** Fires when `P90_ALERT_DAYS` adjacent days in the range each have a p90 above the threshold. A day with no answered turn breaks the run. */
export function paceAlert(days: readonly PaceDay[]): PaceAlert {
  const base = { thresholdMs: P90_ALERT_MS, days: P90_ALERT_DAYS };
  let run = 0, last: string | null = null;
  for (const d of days) {
    if (d.p90Ms !== null && d.p90Ms > P90_ALERT_MS) { run++; if (run >= P90_ALERT_DAYS) last = d.day; } else run = 0;
  }
  return { fired: last !== null, ...base, lastDay: last };
}
