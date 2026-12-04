import type { SqlDb, SqlValue } from '../db/sql.js';
import { aggregate, compareCount, compareNullable, compareRate, countOf, groupedDays, percentiles, rate, type CountCompare } from './aggregate.js';
import { INDEXED_AT, indexedParams } from './range.js';
import { paceAlert, paceDays } from './pace.js';
import type { MetricSection } from './section.js';

/**
 * Web questions (#1087). A 429 (quota spent, or the previous question still running) is answered
 * before a row is written, so `rateLimited` stays null: those requests are neither successes nor
 * failures. Success is ok / questions over the rows that were written.
 */

const TOTALS = `SELECT
  COUNT(*) AS questions,
  COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS ok,
  COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
  COALESCE(SUM(CASE WHEN status = 'timeout' THEN 1 ELSE 0 END), 0) AS timeout,
  COALESCE(SUM(CASE WHEN status = 'aborted' THEN 1 ELSE 0 END), 0) AS aborted,
  COALESCE(SUM(CASE WHEN viewer = 'guest' THEN 1 ELSE 0 END), 0) AS guest,
  COALESCE(SUM(CASE WHEN viewer = 'account' THEN 1 ELSE 0 END), 0) AS account,
  COALESCE(SUM(CASE WHEN retrieved = 0 THEN 1 ELSE 0 END), 0) AS missed
FROM web_agent_turns WHERE ${INDEXED_AT}`;

const DAY_KEYS = ['questions', 'ok', 'failed', 'timeout', 'aborted', 'missed'] as const;

interface Totals {
  questions: number;
  ok: number;
  failed: number;
  timeout: number;
  aborted: number;
  guest: number;
  account: number;
  missed: number;
}

async function totals(sql: SqlDb, params: SqlValue[]): Promise<Totals> {
  const row = await aggregate<Record<string, SqlValue>>(sql, TOTALS, params);
  return {
    questions: countOf(row.questions), ok: countOf(row.ok), failed: countOf(row.failed), timeout: countOf(row.timeout),
    aborted: countOf(row.aborted), guest: countOf(row.guest), account: countOf(row.account), missed: countOf(row.missed),
  };
}

export const qaSection: MetricSection = {
  id: 'qa',
  async load(sql, range) {
    const [current, previous, paceCurrent, pacePrevious, days, pace] = await Promise.all([
      totals(sql, indexedParams(range.current)),
      totals(sql, indexedParams(range.previous)),
      percentiles(sql, 'web_agent_turns', range.current, 'ok'),
      percentiles(sql, 'web_agent_turns', range.previous, 'ok'),
      groupedDays(sql, 'web_agent_turns', range.from, range.to, range.current,
        `COUNT(*) AS questions,
         COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS ok,
         COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
         COALESCE(SUM(CASE WHEN status = 'timeout' THEN 1 ELSE 0 END), 0) AS timeout,
         COALESCE(SUM(CASE WHEN status = 'aborted' THEN 1 ELSE 0 END), 0) AS aborted,
         COALESCE(SUM(CASE WHEN retrieved = 0 THEN 1 ELSE 0 END), 0) AS missed`,
        DAY_KEYS),
      paceDays(sql, range.from, range.to, range.current),
    ]);
    const status = (key: keyof Totals): CountCompare => compareCount(current[key], previous[key]);
    return {
      questions: status('questions'),
      status: { ok: status('ok'), failed: status('failed'), timeout: status('timeout'), aborted: status('aborted') },
      successRate: compareRate(rate(current.ok, current.questions), rate(previous.ok, previous.questions)),
      rateLimited: compareRate(null, null),
      guestShare: compareRate(rate(current.guest, current.questions), rate(previous.guest, previous.questions)),
      accountShare: compareRate(rate(current.account, current.questions), rate(previous.account, previous.questions)),
      missedShare: compareRate(rate(current.missed, current.questions), rate(previous.missed, previous.questions)),
      p50Ms: compareNullable(paceCurrent.p50, pacePrevious.p50),
      p95Ms: compareNullable(paceCurrent.p95, pacePrevious.p95),
      days,
      // #1332: per-day pace of answered turns, and the two-days-over-threshold note.
      pace,
      paceAlert: paceAlert(pace),
    };
  },
};
