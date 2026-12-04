import type { SqlDb, SqlStatement } from './sql.js';

/** Stored row shape in the unified `job_leases` table (`0088_unified_kv_and_leases.sql`). */
export interface JobLeaseRow {
  job_name: string;
  owner: string;
  lease_until: number;
  cursor: string | null;
  updated_at: string;
}

export interface AcquireLeaseInput {
  jobName: string;
  owner: string;
  ttlMs: number;
  nowMs?: number;
}

export interface RenewLeaseInput {
  jobName: string;
  owner: string;
  ttlMs: number;
  /** When defined (string or null), overwrites stored cursor; when omitted, leaves existing cursor untouched. */
  cursor?: string | null;
  nowMs?: number;
}

export interface ReleaseLeaseInput {
  jobName: string;
  owner: string;
  /** When defined (string or null), updates cursor and sets `lease_until = 0` instead of deleting the row. */
  cursor?: string | null;
  /** When true without `cursor`, keeps the row with `lease_until = 0` and its existing cursor intact. */
  keepRow?: boolean;
  nowMs?: number;
}

function resolveNowMs(nowMs?: number): number {
  return nowMs ?? Date.now();
}

/**
 * Atomically acquires `jobName` when absent or expired (`lease_until <= nowMs`), preserving any
 * previously persisted `cursor`. Returns the active lease row, or `null` when held by another owner.
 */
export async function acquireLease(sql: SqlDb, input: AcquireLeaseInput): Promise<JobLeaseRow | null> {
  const now = resolveNowMs(input.nowMs);
  const leaseUntil = Math.max(0, Math.trunc(now + input.ttlMs));
  const updatedAt = new Date(now).toISOString();
  return sql
    .prepare(
      'INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at) VALUES (?, ?, ?, NULL, ?) '
      + 'ON CONFLICT(job_name) DO UPDATE SET owner = excluded.owner, lease_until = excluded.lease_until, updated_at = excluded.updated_at '
      + 'WHERE job_leases.lease_until <= ? '
      + 'RETURNING job_name, owner, lease_until, cursor, updated_at',
    )
    .bind(input.jobName, input.owner, leaseUntil, updatedAt, now)
    .first<JobLeaseRow>();
}

/** Reads the current `job_leases` row for `jobName`, or `null` when absent. */
export async function getLease(sql: SqlDb, jobName: string): Promise<JobLeaseRow | null> {
  return sql
    .prepare('SELECT job_name, owner, lease_until, cursor, updated_at FROM job_leases WHERE job_name = ?')
    .bind(jobName)
    .first<JobLeaseRow>();
}

/** Extends a held lease (and optionally checkpoints `cursor`) only while `owner` still holds it. */
export async function renewLease(sql: SqlDb, input: RenewLeaseInput): Promise<boolean> {
  const now = resolveNowMs(input.nowMs);
  const leaseUntil = Math.max(0, Math.trunc(now + input.ttlMs));
  const updatedAt = new Date(now).toISOString();
  const hasCursor = input.cursor !== undefined ? 1 : 0;
  const cursorVal = input.cursor ?? null;
  const { changes } = await sql
    .prepare(
      'UPDATE job_leases SET lease_until = ?, cursor = CASE WHEN ? = 1 THEN ? ELSE cursor END, updated_at = ? '
      + 'WHERE job_name = ? AND owner = ?',
    )
    .bind(leaseUntil, hasCursor, cursorVal, updatedAt, input.jobName, input.owner)
    .run();
  return changes > 0;
}

/** Statement: releases `jobName` if owned by `owner` (updates cursor with `lease_until = 0` or deletes the row). */
export function releaseLeaseStmt(sql: SqlDb, input: ReleaseLeaseInput): SqlStatement {
  if (input.cursor !== undefined || input.keepRow) {
    const now = resolveNowMs(input.nowMs);
    const updatedAt = new Date(now).toISOString();
    const hasCursor = input.cursor !== undefined ? 1 : 0;
    const cursorVal = input.cursor ?? null;
    return sql
      .prepare(
        'UPDATE job_leases SET lease_until = 0, cursor = CASE WHEN ? = 1 THEN ? ELSE cursor END, updated_at = ? '
        + 'WHERE job_name = ? AND owner = ?',
      )
      .bind(hasCursor, cursorVal, updatedAt, input.jobName, input.owner);
  }
  return sql
    .prepare('DELETE FROM job_leases WHERE job_name = ? AND owner = ?')
    .bind(input.jobName, input.owner);
}

/** Releases a held lease when `owner` matches; returns `true` when the row was updated or deleted. */
export async function releaseLease(sql: SqlDb, input: ReleaseLeaseInput): Promise<boolean> {
  const { changes } = await releaseLeaseStmt(sql, input).run();
  return changes > 0;
}

/** Removes expired cursor-less leases so non-cursor jobs do not accumulate stale rows. */
export async function pruneExpiredLeases(sql: SqlDb, beforeMs?: number): Promise<number> {
  const cutoff = resolveNowMs(beforeMs);
  const { changes } = await sql
    .prepare('DELETE FROM job_leases WHERE lease_until <= ? AND cursor IS NULL')
    .bind(cutoff)
    .run();
  return changes;
}
