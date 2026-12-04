import type { SqlDb, SqlStatement, SqlValue } from '../db/sql.js';

/**
 * One row of session_daily_stats_by_group (gateway/migrations/0068_session_daily_stats_by_group.sql): the only shape the writer
 * (src/sessions/daily-stats.ts) and the /api/stats readers share. No Node-only imports: the Worker loads this.
 */
export interface DailyTopic { sample: string; count: number; tokens: string[] }
export interface DailyRow {
  day: string;
  /** Opaque group key (groupKey in daily-stats-core.ts); '' when the group is unknown. One row per (day, group), #1275. */
  group: string;
  userCount: number;
  botCount: number;
  minT: string;
  maxT: string;
  speakers: string[];
  topics: DailyTopic[];
  sourceSig: string;
  rolledAt: string;
}

/** Clusters kept per day, and tokens kept per cluster: bounds the row (D1 rows ≤ 2 MB, a request ≤ 512 KB). */
export const DAY_TOPICS = 40;
export const TOPIC_TOKENS = 120;

export const DAILY_COLUMNS = 'day, grp, user_count, bot_count, min_t, max_t, speakers, topics, source_sig, rolled_at';

/**
 * The only write. A recomputed day replaces the row, unless nothing changed (same sig) or the stored (day, group) holds
 * more messages: a slower writer with an older snapshot must not undo a newer one. The key is per group, so the origin's
 * rows and the Worker's rows of one day never replace each other (#1275). Not a DELETE, not an UPDATE
 * statement: the entry endpoint lets this table take only this form (src/entries/entry-sql.ts).
 */
export const UPSERT_DAILY_SQL = `INSERT INTO session_daily_stats_by_group (${DAILY_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(day, grp) DO UPDATE SET user_count = excluded.user_count, bot_count = excluded.bot_count, min_t = excluded.min_t,
  max_t = excluded.max_t, speakers = excluded.speakers, topics = excluded.topics, source_sig = excluded.source_sig, rolled_at = excluded.rolled_at
WHERE excluded.source_sig <> session_daily_stats_by_group.source_sig
  AND excluded.user_count + excluded.bot_count >= session_daily_stats_by_group.user_count + session_daily_stats_by_group.bot_count`;

/** Rows of the days in [from, to] (inclusive YYYY-MM-DD), oldest first: one per group per day. A primary-key range. */
export const SELECT_DAILY_SQL = `SELECT ${DAILY_COLUMNS} FROM session_daily_stats_by_group WHERE day >= ? AND day <= ? ORDER BY day, grp`;

export function encodeDailyRow(row: DailyRow): SqlValue[] {
  return [row.day, row.group, row.userCount, row.botCount, row.minT, row.maxT, JSON.stringify(row.speakers), JSON.stringify(row.topics), row.sourceSig, row.rolledAt];
}

export function decodeDailyRow(r: Record<string, unknown>): DailyRow {
  return {
    day: String(r.day),
    group: String(r.grp ?? ''),
    userCount: Number(r.user_count),
    botCount: Number(r.bot_count),
    minT: String(r.min_t),
    maxT: String(r.max_t),
    speakers: JSON.parse(String(r.speakers)) as string[],
    topics: JSON.parse(String(r.topics)) as DailyTopic[],
    sourceSig: String(r.source_sig),
    rolledAt: String(r.rolled_at),
  };
}

/** Batches of upserts that stay under the endpoint's 100 statements and 512 KB per request. */
export function dailyBatches(sql: SqlDb, rows: DailyRow[], maxBytes = 300_000, maxStatements = 50): SqlStatement[][] {
  const out: SqlStatement[][] = [];
  let batch: SqlStatement[] = [];
  let bytes = 0;
  for (const row of rows) {
    const values = encodeDailyRow(row);
    const size = values.reduce<number>((n, v) => n + String(v).length * 3, 0);
    if (batch.length && (bytes + size > maxBytes || batch.length >= maxStatements)) { out.push(batch); batch = []; bytes = 0; }
    batch.push(sql.prepare(UPSERT_DAILY_SQL).bind(...values));
    bytes += size;
  }
  if (batch.length) out.push(batch);
  return out;
}

export async function upsertDailyRows(sql: SqlDb, rows: DailyRow[]): Promise<number> {
  let changed = 0;
  for (const batch of dailyBatches(sql, rows)) for (const r of await sql.batch(batch)) changed += r.changes;
  return changed;
}

export async function readDailyRows(sql: SqlDb, from: string, to: string): Promise<DailyRow[]> {
  return (await sql.prepare(SELECT_DAILY_SQL).bind(from, to).all()).map(decodeDailyRow);
}
