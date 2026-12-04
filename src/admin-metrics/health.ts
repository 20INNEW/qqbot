import type { SqlDb, SqlValue } from '../db/sql.js';
import { aggregate, compareCount, countOf, groupedDays } from './aggregate.js';
import { INDEXED_AT, indexedParams } from './range.js';
import type { MetricSection } from './section.js';

/**
 * Failure, timeout and fallback trends (#1087), plus the current ingest-alert counters.
 * `group_agent_alert_state` is one row per group and has no history, so `alerts` is a snapshot.
 */

const WEB = `SELECT
  COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
  COALESCE(SUM(CASE WHEN status = 'timeout' THEN 1 ELSE 0 END), 0) AS timeout
FROM web_agent_turns WHERE ${INDEXED_AT}`;

const GROUP = `SELECT
  COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
  COALESCE(SUM(CASE WHEN status = 'timeout' THEN 1 ELSE 0 END), 0) AS timeout,
  COALESCE(SUM(CASE WHEN fallback = 1 THEN 1 ELSE 0 END), 0) AS fallback
FROM group_agent_turns WHERE ${INDEXED_AT}`;

const ALERTS = `SELECT
  COUNT(*) AS groups,
  COALESCE(SUM(COALESCE(CAST(json_extract(value, '$.ingest_failures') AS INTEGER), 0)), 0) AS ingest_failures,
  COALESCE(SUM(CASE WHEN json_extract(value, '$.ingest_alerted_at') IS NOT NULL THEN 1 ELSE 0 END), 0) AS ingest_alerted,
  COALESCE(SUM(CASE WHEN json_extract(value, '$.mention_alerted_at') IS NOT NULL THEN 1 ELSE 0 END), 0) AS mention_alerted
FROM kv_state
WHERE namespace = 'group_alert_state'`;

async function pair(sql: SqlDb, text: string, current: SqlValue[], previous: SqlValue[], keys: readonly string[]) {
  const [left, right] = await Promise.all([
    aggregate<Record<string, SqlValue>>(sql, text, current),
    aggregate<Record<string, SqlValue>>(sql, text, previous),
  ]);
  return Object.fromEntries(keys.map(key => [key, compareCount(countOf(left[key]), countOf(right[key]))]));
}

export const healthSection: MetricSection = {
  id: 'health',
  async load(sql, range) {
    const [web, group, webDays, groupDays, alerts] = await Promise.all([
      pair(sql, WEB, indexedParams(range.current), indexedParams(range.previous), ['failed', 'timeout']),
      pair(sql, GROUP, indexedParams(range.current), indexedParams(range.previous), ['failed', 'timeout', 'fallback']),
      groupedDays(sql, 'web_agent_turns', range.from, range.to, range.current,
        `COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
         COALESCE(SUM(CASE WHEN status = 'timeout' THEN 1 ELSE 0 END), 0) AS timeout`,
        ['failed', 'timeout']),
      groupedDays(sql, 'group_agent_turns', range.from, range.to, range.current,
        `COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
         COALESCE(SUM(CASE WHEN status = 'timeout' THEN 1 ELSE 0 END), 0) AS timeout,
         COALESCE(SUM(CASE WHEN fallback = 1 THEN 1 ELSE 0 END), 0) AS fallback`,
        ['failed', 'timeout', 'fallback']),
      aggregate<Record<string, SqlValue>>(sql, ALERTS, []),
    ]);
    return {
      web: { ...web, days: webDays },
      group: { ...group, days: groupDays },
      alerts: {
        groups: countOf(alerts.groups),
        ingestFailures: countOf(alerts.ingest_failures),
        ingestAlerted: countOf(alerts.ingest_alerted),
        mentionAlerted: countOf(alerts.mention_alerted),
      },
    };
  },
};
