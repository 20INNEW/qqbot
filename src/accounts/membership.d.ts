import type { SqlDb, SqlStatement } from '../db/sql.js';

export const MEMBERSHIP_REFRESH: { readonly everyMs: number; readonly staleAfterMs: number; readonly perRun: number; readonly pauseMs: number };
export function membershipStatements(sql: SqlDb, qqId: number, inGroup: boolean, nowMs: number): SqlStatement[];
export function staleMembers(sql: SqlDb, nowMs: number, maxAgeMs: number, limit: number): Promise<number[]>;
export function memberOfAny(groups: readonly number[], qqId: number, check: (group: number, qqId: number) => Promise<boolean>): Promise<boolean>;
export function refreshStaleMembers(opts: {
  sql: SqlDb;
  isMember: (qqId: number) => Promise<boolean>;
  now?: () => number;
  maxAgeMs?: number;
  limit?: number;
  pause?: () => Promise<void>;
}): Promise<{ listed: number; checked: number; failed: number }>;
