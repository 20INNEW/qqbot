import type { SqlDb, SqlStatement } from './sql.js';

/** Stored row shape in the unified `rate_counters` table (`0089_unified_rate_counters.sql`). */
export interface RateCounterRow {
  namespace: string;
  subject: string;
  window: string;
  count: number;
  meta: string | null;
  expires_at: number;
}

export interface RateCounterKey {
  namespace: string;
  subject: string;
  window: string;
}

export interface IncrementCounterInput extends RateCounterKey {
  expiresAt: number;
  delta?: number;
  /** Optional metadata; when defined, updates `meta` on upsert, otherwise preserves existing `meta`. */
  meta?: string | null;
}

export interface TakeCounterInput extends IncrementCounterInput {
  /** Maximum count allowed after incrementing (`count + delta <= limit`). */
  limit: number;
}

export interface WindowTotalRow {
  window: string;
  total: number;
  subjects: number;
}

/** Reads the full counter row for `(namespace, subject, window)`, or `null` when absent. */
export async function getCounter(sql: SqlDb, key: RateCounterKey): Promise<RateCounterRow | null> {
  return sql
    .prepare('SELECT namespace, subject, window, count, meta, expires_at FROM rate_counters WHERE namespace = ? AND subject = ? AND window = ?')
    .bind(key.namespace, key.subject, key.window)
    .first<RateCounterRow>();
}

/** Reads the integer count for `(namespace, subject, window)`, defaulting to `0` when absent. */
export async function getCounterCount(sql: SqlDb, key: RateCounterKey): Promise<number> {
  const row = await sql
    .prepare('SELECT count FROM rate_counters WHERE namespace = ? AND subject = ? AND window = ?')
    .bind(key.namespace, key.subject, key.window)
    .first<{ count: number }>();
  return row ? Number(row.count) : 0;
}

/** Reads multiple keys via primary-key `UNION ALL` lookup (avoids table scans). */
export async function getCountersBatch(sql: SqlDb, keys: readonly RateCounterKey[]): Promise<Map<string, RateCounterRow>> {
  const out = new Map<string, RateCounterRow>();
  if (keys.length === 0) return out;
  const selectSql = keys
    .map(() => 'SELECT namespace, subject, window, count, meta, expires_at FROM rate_counters WHERE namespace = ? AND subject = ? AND window = ?')
    .join(' UNION ALL ');
  const params: string[] = [];
  for (const k of keys) params.push(k.namespace, k.subject, k.window);
  const rows = await sql.prepare(selectSql).bind(...params).all<RateCounterRow>();
  for (const row of rows) out.set(`${row.namespace}\0${row.subject}\0${row.window}`, row);
  return out;
}

/** Reads `(window, count)` series for one fixed `(namespace, subject)` across `[fromWindow, toWindow]`. */
export async function getSubjectWindowSeries(
  sql: SqlDb,
  namespace: string,
  subject: string,
  fromWindow: string,
  toWindow: string,
): Promise<{ window: string; count: number }[]> {
  return sql
    .prepare(
      'SELECT window, count FROM rate_counters WHERE namespace = ? AND subject = ? AND window >= ? AND window <= ? ORDER BY window',
    )
    .bind(namespace, subject, fromWindow, toWindow)
    .all<{ window: string; count: number }>();
}

/** Aggregates subject counts and totals per window across `[fromWindow, toWindow]` using `rate_counters_ns_window`. */
export async function sumNamespaceByWindow(
  sql: SqlDb,
  namespace: string,
  fromWindow: string,
  toWindow: string,
): Promise<WindowTotalRow[]> {
  return sql
    .prepare(
      'SELECT window, COALESCE(SUM(count), 0) AS total, COUNT(*) AS subjects '
      + 'FROM rate_counters WHERE namespace = ? AND window >= ? AND window <= ? GROUP BY window ORDER BY window',
    )
    .bind(namespace, fromWindow, toWindow)
    .all<WindowTotalRow>();
}

/** Counts distinct subjects in `namespace` across `[fromWindow, toWindow]` using `rate_counters_ns_window`. */
export async function countDistinctSubjectsInWindow(
  sql: SqlDb,
  namespace: string,
  fromWindow: string,
  toWindow: string,
): Promise<number> {
  const row = await sql
    .prepare(
      'SELECT COUNT(DISTINCT subject) AS n FROM rate_counters WHERE namespace = ? AND window >= ? AND window <= ?',
    )
    .bind(namespace, fromWindow, toWindow)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** Statement: increments counter unconditionally (creates with `delta` when absent). */
export function incrementCounterStmt(sql: SqlDb, input: IncrementCounterInput): SqlStatement {
  const delta = Math.max(0, Math.trunc(input.delta ?? 1));
  const hasMeta = input.meta !== undefined ? 1 : 0;
  const metaVal = input.meta ?? null;
  const expiresAt = Math.max(0, Math.trunc(input.expiresAt));
  return sql
    .prepare(
      'INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at) VALUES (?, ?, ?, ?, ?, ?) '
      + 'ON CONFLICT(namespace, subject, window) DO UPDATE SET '
      + 'count = rate_counters.count + excluded.count, '
      + 'meta = CASE WHEN ? = 1 THEN excluded.meta ELSE rate_counters.meta END, '
      + 'expires_at = MAX(rate_counters.expires_at, excluded.expires_at)',
    )
    .bind(input.namespace, input.subject, input.window, delta, metaVal, expiresAt, hasMeta);
}

/** Increments counter unconditionally and returns the resulting row. */
export async function incrementCounter(sql: SqlDb, input: IncrementCounterInput): Promise<RateCounterRow> {
  const delta = Math.max(0, Math.trunc(input.delta ?? 1));
  const hasMeta = input.meta !== undefined ? 1 : 0;
  const metaVal = input.meta ?? null;
  const expiresAt = Math.max(0, Math.trunc(input.expiresAt));
  const row = await sql
    .prepare(
      'INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at) VALUES (?, ?, ?, ?, ?, ?) '
      + 'ON CONFLICT(namespace, subject, window) DO UPDATE SET '
      + 'count = rate_counters.count + excluded.count, '
      + 'meta = CASE WHEN ? = 1 THEN excluded.meta ELSE rate_counters.meta END, '
      + 'expires_at = MAX(rate_counters.expires_at, excluded.expires_at) '
      + 'RETURNING namespace, subject, window, count, meta, expires_at',
    )
    .bind(input.namespace, input.subject, input.window, delta, metaVal, expiresAt, hasMeta)
    .first<RateCounterRow>();
  if (!row) throw new Error('rate_counters: incrementCounter returned no row');
  return row;
}

/**
 * Statement: atomically increments counter only if `count + delta <= limit` (when `limit >= delta`).
 * Leaves existing row untouched and performs 0 changes when over limit.
 */
export function takeCounterStmt(sql: SqlDb, input: TakeCounterInput): SqlStatement {
  const delta = Math.max(1, Math.trunc(input.delta ?? 1));
  const limit = Math.max(0, Math.trunc(input.limit));
  const hasMeta = input.meta !== undefined ? 1 : 0;
  const metaVal = input.meta ?? null;
  const expiresAt = Math.max(0, Math.trunc(input.expiresAt));
  // Guard initial insert with WHERE ? <= ? so limit = 0 (or limit < delta) performs 0 inserts and 0 updates.
  return sql
    .prepare(
      'INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at) '
      + 'SELECT ?, ?, ?, ?, ?, ? WHERE ? <= ? '
      + 'ON CONFLICT(namespace, subject, window) DO UPDATE SET '
      + 'count = rate_counters.count + excluded.count, '
      + 'meta = CASE WHEN ? = 1 THEN excluded.meta ELSE rate_counters.meta END, '
      + 'expires_at = MAX(rate_counters.expires_at, excluded.expires_at) '
      + 'WHERE rate_counters.count + excluded.count <= ?',
    )
    .bind(
      input.namespace,
      input.subject,
      input.window,
      delta,
      metaVal,
      expiresAt,
      delta,
      limit,
      hasMeta,
      limit,
    );
}

/**
 * Atomically reserves `delta` units if `count + delta <= limit`.
 * Returns the updated counter row when allowed, or `null` when rejected by `limit`.
 */
export async function takeCounter(sql: SqlDb, input: TakeCounterInput): Promise<RateCounterRow | null> {
  const delta = Math.max(1, Math.trunc(input.delta ?? 1));
  const limit = Math.max(0, Math.trunc(input.limit));
  if (limit < delta) return null;
  const hasMeta = input.meta !== undefined ? 1 : 0;
  const metaVal = input.meta ?? null;
  const expiresAt = Math.max(0, Math.trunc(input.expiresAt));
  return sql
    .prepare(
      'INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at) VALUES (?, ?, ?, ?, ?, ?) '
      + 'ON CONFLICT(namespace, subject, window) DO UPDATE SET '
      + 'count = rate_counters.count + excluded.count, '
      + 'meta = CASE WHEN ? = 1 THEN excluded.meta ELSE rate_counters.meta END, '
      + 'expires_at = MAX(rate_counters.expires_at, excluded.expires_at) '
      + 'WHERE rate_counters.count + excluded.count <= ? '
      + 'RETURNING namespace, subject, window, count, meta, expires_at',
    )
    .bind(input.namespace, input.subject, input.window, delta, metaVal, expiresAt, hasMeta, limit)
    .first<RateCounterRow>();
}

/** Statement: deletes counters in `namespace` with `window < beforeWindow` (uses `rate_counters_ns_window`). */
export function purgeWindowBeforeStmt(sql: SqlDb, namespace: string, beforeWindow: string): SqlStatement {
  return sql
    .prepare('DELETE FROM rate_counters WHERE namespace = ? AND window < ?')
    .bind(namespace, beforeWindow);
}

/** Statement: deletes expired counters (`expires_at > 0 AND expires_at < beforeMs`, preserving permanent `expires_at = 0` counters). */
export function purgeExpiredCountersStmt(sql: SqlDb, beforeMs?: number): SqlStatement {
  const cutoff = Math.max(0, Math.trunc(beforeMs ?? Date.now()));
  return sql.prepare('DELETE FROM rate_counters WHERE expires_at > 0 AND expires_at < ?').bind(cutoff);
}

/** Deletes expired counters (`expires_at > 0 AND expires_at < beforeMs`, preserving permanent `expires_at = 0` counters). */
export async function purgeExpiredCounters(sql: SqlDb, beforeMs?: number, limit?: number): Promise<number> {
  const cutoff = Math.max(0, Math.trunc(beforeMs ?? Date.now()));
  if (limit !== undefined && limit > 0) {
    const { changes } = await sql
      .prepare('DELETE FROM rate_counters WHERE rowid IN (SELECT rowid FROM rate_counters WHERE expires_at > 0 AND expires_at < ? LIMIT ?)')
      .bind(cutoff, Math.trunc(limit))
      .run();
    return changes;
  }
  const { changes } = await purgeExpiredCountersStmt(sql, cutoff).run();
  return changes;
}
