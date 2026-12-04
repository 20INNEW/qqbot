import type { SqlDb, SqlStatement, SqlValue } from './sql.js';

/** Stored row shape in the unified `kv_state` table (`0088_unified_kv_and_leases.sql`). */
export interface KvEntry {
  namespace: string;
  key: string;
  value: string;
  updated_at: string;
}

/** Raw SQL template + bound parameters for stores that assemble plain statement lists. */
export interface KvSqlQuery {
  sql: string;
  params: SqlValue[];
}

function isoNow(now?: string): string {
  return now ?? new Date().toISOString();
}

/** Builds a raw `INSERT ... ON CONFLICT DO UPDATE` query for `kv_state`. */
export function kvUpsertSql(namespace: string, key: string, value: string, updatedAt?: string): KvSqlQuery {
  return {
    sql: 'INSERT INTO kv_state (namespace, key, value, updated_at) VALUES (?, ?, ?, ?) '
      + 'ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    params: [namespace, key, value, isoNow(updatedAt)],
  };
}

/** Builds a raw `DELETE` query for one key in `kv_state`. */
export function kvDeleteSql(namespace: string, key: string): KvSqlQuery {
  return {
    sql: 'DELETE FROM kv_state WHERE namespace = ? AND key = ?',
    params: [namespace, key],
  };
}

/** Reads the raw string value for `(namespace, key)`, or `null` when absent. */
export async function getKv(sql: SqlDb, namespace: string, key: string): Promise<string | null> {
  const row = await sql
    .prepare('SELECT value FROM kv_state WHERE namespace = ? AND key = ?')
    .bind(namespace, key)
    .first<{ value: string }>();
  return row ? row.value : null;
}

/** Reads the full row `(namespace, key, value, updated_at)`, or `null` when absent. */
export async function getKvEntry(sql: SqlDb, namespace: string, key: string): Promise<KvEntry | null> {
  return sql
    .prepare('SELECT namespace, key, value, updated_at FROM kv_state WHERE namespace = ? AND key = ?')
    .bind(namespace, key)
    .first<KvEntry>();
}

/** Reads multiple keys in one namespace via primary-key `IN (...)` lookup. */
export async function getKvMany(sql: SqlDb, namespace: string, keys: readonly string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (keys.length === 0) return out;
  const unique = [...new Set(keys)];
  const placeholders = unique.map(() => '?').join(',');
  const rows = await sql
    .prepare(`SELECT key, value FROM kv_state WHERE namespace = ? AND key IN (${placeholders})`)
    .bind(namespace, ...unique)
    .all<{ key: string; value: string }>();
  for (const row of rows) out[row.key] = row.value;
  return out;
}

/** Reads every key/value pair under `namespace` ordered by `key`. */
export async function getKvNamespace(sql: SqlDb, namespace: string): Promise<Record<string, string>> {
  const rows = await sql
    .prepare('SELECT key, value FROM kv_state WHERE namespace = ? ORDER BY key')
    .bind(namespace)
    .all<{ key: string; value: string }>();
  const out: Record<string, string> = {};
  for (const row of rows) out[row.key] = row.value;
  return out;
}

/** Reads all entries (`key`, `value`, `updated_at`) under `namespace` ordered by `key`. */
export async function listKvNamespace(sql: SqlDb, namespace: string): Promise<KvEntry[]> {
  return sql
    .prepare('SELECT namespace, key, value, updated_at FROM kv_state WHERE namespace = ? ORDER BY key')
    .bind(namespace)
    .all<KvEntry>();
}

/** Statement: upserts `(namespace, key)` in `kv_state`. */
export function setKvStmt(sql: SqlDb, namespace: string, key: string, value: string, updatedAt?: string): SqlStatement {
  const q = kvUpsertSql(namespace, key, value, updatedAt);
  return sql.prepare(q.sql).bind(...q.params);
}

/** Upserts `(namespace, key)` in `kv_state`. */
export async function setKv(sql: SqlDb, namespace: string, key: string, value: string, updatedAt?: string): Promise<void> {
  await setKvStmt(sql, namespace, key, value, updatedAt).run();
}

/** Statement: inserts `(namespace, key)` only when absent. */
export function setKvIfAbsentStmt(sql: SqlDb, namespace: string, key: string, value: string, updatedAt?: string): SqlStatement {
  return sql
    .prepare('INSERT INTO kv_state (namespace, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(namespace, key) DO NOTHING')
    .bind(namespace, key, value, isoNow(updatedAt));
}

/** Inserts `(namespace, key)` only when absent; returns `true` when inserted. */
export async function setKvIfAbsent(sql: SqlDb, namespace: string, key: string, value: string, updatedAt?: string): Promise<boolean> {
  const { changes } = await setKvIfAbsentStmt(sql, namespace, key, value, updatedAt).run();
  return changes > 0;
}

/** Statement: atomic compare-and-swap update requiring current value to equal `expectedValue`. */
export function casKvStmt(
  sql: SqlDb,
  namespace: string,
  key: string,
  expectedValue: string,
  nextValue: string,
  updatedAt?: string,
): SqlStatement {
  return sql
    .prepare('UPDATE kv_state SET value = ?, updated_at = ? WHERE namespace = ? AND key = ? AND value = ?')
    .bind(nextValue, isoNow(updatedAt), namespace, key, expectedValue);
}

/** Atomically updates `(namespace, key)` only if its value still equals `expectedValue`. */
export async function casKv(
  sql: SqlDb,
  namespace: string,
  key: string,
  expectedValue: string,
  nextValue: string,
  updatedAt?: string,
): Promise<boolean> {
  const { changes } = await casKvStmt(sql, namespace, key, expectedValue, nextValue, updatedAt).run();
  return changes > 0;
}

/** Statement: deletes `(namespace, key)`. */
export function deleteKvStmt(sql: SqlDb, namespace: string, key: string): SqlStatement {
  const q = kvDeleteSql(namespace, key);
  return sql.prepare(q.sql).bind(...q.params);
}

/** Deletes `(namespace, key)`; returns `true` if a row existed. */
export async function deleteKv(sql: SqlDb, namespace: string, key: string): Promise<boolean> {
  const { changes } = await deleteKvStmt(sql, namespace, key).run();
  return changes > 0;
}

/** Statement: deletes `(namespace, key)` only if its value equals `expectedValue`. */
export function deleteKvIfStmt(sql: SqlDb, namespace: string, key: string, expectedValue: string): SqlStatement {
  return sql
    .prepare('DELETE FROM kv_state WHERE namespace = ? AND key = ? AND value = ?')
    .bind(namespace, key, expectedValue);
}

/** Deletes `(namespace, key)` only when its stored value equals `expectedValue`. */
export async function deleteKvIf(sql: SqlDb, namespace: string, key: string, expectedValue: string): Promise<boolean> {
  const { changes } = await deleteKvIfStmt(sql, namespace, key, expectedValue).run();
  return changes > 0;
}

/** Statement: deletes every key in `namespace`. */
export function deleteKvNamespaceStmt(sql: SqlDb, namespace: string): SqlStatement {
  return sql.prepare('DELETE FROM kv_state WHERE namespace = ?').bind(namespace);
}

/** Reads and JSON-parses `(namespace, key)`, returning `null` if absent. */
export async function getKvJson<T>(sql: SqlDb, namespace: string, key: string): Promise<T | null> {
  const raw = await getKv(sql, namespace, key);
  return raw === null ? null : (JSON.parse(raw) as T);
}

/** Statement: JSON-serializes and upserts `(namespace, key)`. */
export function setKvJsonStmt(sql: SqlDb, namespace: string, key: string, data: unknown, updatedAt?: string): SqlStatement {
  return setKvStmt(sql, namespace, key, JSON.stringify(data), updatedAt);
}

/** JSON-serializes and upserts `(namespace, key)`. */
export async function setKvJson(sql: SqlDb, namespace: string, key: string, data: unknown, updatedAt?: string): Promise<void> {
  await setKvJsonStmt(sql, namespace, key, data, updatedAt).run();
}
