import type { SqlDb, SqlValue } from '../db/sql.js';
import { aggregate, compareCount, compareNullable, compareRate, countOf, groupedDays, percentiles, rate, type CountCompare } from './aggregate.js';
import { INDEXED_AT, indexedParams, type Bounds } from './range.js';
import type { MetricSection } from './section.js';

/**
 * Cloud group turns (#1087). `refusalHits` counts `refusal_hits` rows in the window and nothing
 * else: no group id, message id or user id. Failure strings that are not a known code are counted
 * as `other` (or `queue` when the code starts with `queue_`) and the original text is not returned.
 */

const KNOWN = new Set(['quota', 'rate_limit', 'overload', 'service', 'no_progress', 'authentication', 'reset', 'deadline', 'stopped']);

const TOTALS = `SELECT
  COUNT(*) AS turns,
  COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS ok,
  COALESCE(SUM(CASE WHEN status = 'refused' THEN 1 ELSE 0 END), 0) AS refused,
  COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
  COALESCE(SUM(CASE WHEN status = 'timeout' THEN 1 ELSE 0 END), 0) AS timeout,
  COALESCE(SUM(CASE WHEN status = 'aborted' THEN 1 ELSE 0 END), 0) AS aborted,
  COALESCE(SUM(CASE WHEN status = 'dropped' THEN 1 ELSE 0 END), 0) AS dropped,
  COALESCE(SUM(CASE WHEN fallback = 1 THEN 1 ELSE 0 END), 0) AS fallback,
  COALESCE(SUM(tool_calls), 0) AS tool_calls
FROM group_agent_turns WHERE ${INDEXED_AT}`;

const FAILURES = `SELECT failure, COUNT(*) AS n FROM group_agent_turns WHERE ${INDEXED_AT} AND failure IS NOT NULL GROUP BY failure`;

const HITS = `SELECT COUNT(*) AS n FROM refusal_hits WHERE at >= ? AND at < ?`;

const DAY_KEYS = ['turns', 'ok', 'refused', 'failed', 'timeout', 'aborted', 'dropped', 'fallback', 'toolCalls'] as const;
const STATUS_KEYS = ['ok', 'refused', 'failed', 'timeout', 'aborted', 'dropped'] as const;

interface Totals {
  turns: number;
  ok: number;
  refused: number;
  failed: number;
  timeout: number;
  aborted: number;
  dropped: number;
  fallback: number;
  toolCalls: number;
}

function bucket(failure: string): string {
  if (KNOWN.has(failure)) return failure;
  if (failure.startsWith('queue_')) return 'queue';
  // #1463: an answer generated but not confirmed sent. The turn's status stays ok.
  if (failure.startsWith('delivery_')) return 'delivery';
  return 'other';
}

async function totals(sql: SqlDb, params: SqlValue[]): Promise<Totals> {
  const row = await aggregate<Record<string, SqlValue>>(sql, TOTALS, params);
  return {
    turns: countOf(row.turns), ok: countOf(row.ok), refused: countOf(row.refused), failed: countOf(row.failed),
    timeout: countOf(row.timeout), aborted: countOf(row.aborted), dropped: countOf(row.dropped),
    fallback: countOf(row.fallback), toolCalls: countOf(row.tool_calls),
  };
}

async function failures(sql: SqlDb, params: SqlValue[]): Promise<Record<string, number>> {
  const rows = await sql.prepare(FAILURES).bind(...params).all<{ failure: string; n: SqlValue }>();
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const key = bucket(String(row.failure));
    counts[key] = (counts[key] ?? 0) + countOf(row.n);
  }
  return counts;
}

async function hits(sql: SqlDb, bounds: Bounds): Promise<number> {
  const row = await aggregate<{ n: SqlValue }>(sql, HITS, [bounds.start, bounds.end]);
  return countOf(row.n);
}

export const groupSection: MetricSection = {
  id: 'group',
  async load(sql, range) {
    const currentParams = indexedParams(range.current);
    const previousParams = indexedParams(range.previous);
    const [current, previous, failCurrent, failPrevious, hitsCurrent, hitsPrevious, paceCurrent, pacePrevious, days, hitDays] = await Promise.all([
      totals(sql, currentParams),
      totals(sql, previousParams),
      failures(sql, currentParams),
      failures(sql, previousParams),
      hits(sql, range.current),
      hits(sql, range.previous),
      percentiles(sql, 'group_agent_turns', range.current, 'ok'),
      percentiles(sql, 'group_agent_turns', range.previous, 'ok'),
      groupedDays(sql, 'group_agent_turns', range.from, range.to, range.current,
        `COUNT(*) AS turns,
         COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS ok,
         COALESCE(SUM(CASE WHEN status = 'refused' THEN 1 ELSE 0 END), 0) AS refused,
         COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
         COALESCE(SUM(CASE WHEN status = 'timeout' THEN 1 ELSE 0 END), 0) AS timeout,
         COALESCE(SUM(CASE WHEN status = 'aborted' THEN 1 ELSE 0 END), 0) AS aborted,
         COALESCE(SUM(CASE WHEN status = 'dropped' THEN 1 ELSE 0 END), 0) AS dropped,
         COALESCE(SUM(CASE WHEN fallback = 1 THEN 1 ELSE 0 END), 0) AS fallback,
         COALESCE(SUM(tool_calls), 0) AS toolCalls`,
        DAY_KEYS),
      groupedDays(sql, 'refusal_hits', range.from, range.to, range.current, 'COUNT(*) AS refusalHits', ['refusalHits']),
    ]);
    const status = Object.fromEntries(STATUS_KEYS.map(key => [key, compareCount(current[key], previous[key])])) as Record<typeof STATUS_KEYS[number], CountCompare>;
    const keys = [...new Set([...Object.keys(failCurrent), ...Object.keys(failPrevious)])].sort();
    const failure = Object.fromEntries(keys.map(key => [key, compareCount(failCurrent[key] ?? 0, failPrevious[key] ?? 0)]));
    const byDay = new Map(hitDays.map(row => [row.day, row.refusalHits]));
    return {
      turns: compareCount(current.turns, previous.turns),
      answered: compareCount(current.ok, previous.ok),
      status,
      failures: failure,
      fallback: compareCount(current.fallback, previous.fallback),
      fallbackShare: compareRate(rate(current.fallback, current.turns), rate(previous.fallback, previous.turns)),
      toolCalls: compareCount(current.toolCalls, previous.toolCalls),
      p50Ms: compareNullable(paceCurrent.p50, pacePrevious.p50),
      p95Ms: compareNullable(paceCurrent.p95, pacePrevious.p95),
      refusalHits: compareCount(hitsCurrent, hitsPrevious),
      days: days.map(row => ({ ...row, refusalHits: byDay.get(String(row.day)) ?? 0 })),
    };
  },
};
