/**
 * #1154: copy the cloud groups' R2 rows (cloud-groups/<group>/, written before /ingest also wrote D1) into
 * group_messages (0050). Runs in the daily SEAL_CRON right after the seal (worker.ts), so a finished day is one history
 * object (seal-days.ts) plus any later part: about one R2 read per day, not one per message (#1001).
 *
 * Resumable and idempotent: group_messages_backfill (0051) keeps, per group, the last store day read whole
 * (through_day). A run reads the days after it up to yesterday in order and moves through_day after each day's
 * inserts; a run cut off mid-day re-reads that day, and ON CONFLICT(group_id, id) makes the second insert a no-op.
 * Every later run reads the newly finished day too, which fills any row whose live D1 write failed.
 * Bounded: at most MAX_ROWS rows and MAX_OBJECTS R2 objects per run (paid Cron: 10000 subrequests, 15 minutes wall,
 * 30 s CPU, Workers limits retrieved 2026-10-22); the next day's run goes on.
 * complete: through_day has reached live_day, the day the first run saw (the deploy that ships this job also ships the
 * dual write), so every row from before the dual write is in D1. history_search reads D1 only then (history-search.ts).
 * The bot's own archive (R2 sessions/, the Mac mini files) is not copied here. Logs counts only.
 */
import { d1Sql, type D1Like, type SqlDb } from "../db/sql.js";
import { addDays, listGroupRaw, readObjects, type Listed, type RawBucket } from "../dashboard/cloud-projection.js";
import { storeDayOf } from "../dashboard/message-rules.js";
import { groupList } from "./ingest.js";
import { rowStatements, writeStatements } from "./group-messages.js";

/** No cloud group existed before this store day (#334 staging started 2026-10-15). */
export const BACKFILL_FROM = "2026-10-01";
/** Rows inserted per run at most: about ten busy days (~2,100 messages a day on the main group, 2026-10-24). */
export const MAX_ROWS = 20_000;
/** R2 objects per run at most. A finished day that is still all parts (its seal failed) waits when it does not fit. */
export const MAX_OBJECTS = 400;

export interface BackfillEnv {
  DB?: D1Like;
  SESSION_BUCKET?: RawBucket;
  CLOUD_GROUPS?: string;
}

export interface BackfillResult { status: "not_configured" | "done" | "failed"; days: number; rows: number; inserted: number; complete: number; waiting: number }

type Log = (event: string, data: Record<string, number | string>) => void;
const defaultLog: Log = (event, data) => console.log(JSON.stringify({ event, ...data }));

const READ_STATE = `SELECT json_extract(value, '$.through_day') AS through_day,
  json_extract(value, '$.live_day') AS live_day,
  CAST(json_extract(value, '$.complete') AS INTEGER) AS complete
  FROM kv_state WHERE namespace = 'group_messages_backfill' AND key = ?`;
const START = `INSERT INTO kv_state (namespace, key, value, updated_at)
  VALUES ('group_messages_backfill', ?, json_object('through_day', ?, 'live_day', ?, 'complete', 0, 'copied', 0), ?)
  ON CONFLICT(namespace, key) DO NOTHING`;
/** Only forward: a slower overlapping run never moves the watermark back. */
const ADVANCE = `UPDATE kv_state
  SET value = json_set(
        value,
        '$.through_day', ?2,
        '$.complete', CASE WHEN ?2 >= json_extract(value, '$.live_day') THEN 1 ELSE COALESCE(CAST(json_extract(value, '$.complete') AS INTEGER), 0) END,
        '$.copied', COALESCE(CAST(json_extract(value, '$.copied') AS INTEGER), 0) + ?3
      ),
      updated_at = ?4
  WHERE namespace = 'group_messages_backfill' AND key = ?1 AND json_extract(value, '$.through_day') < ?2`;

interface State { through: string; live: string; complete: boolean }

async function stateOf(sql: SqlDb, group: number, today: string, now: string): Promise<State> {
  const key = String(group);
  await sql.prepare(START).bind(key, addDays(BACKFILL_FROM, -1), today, now).run();
  const row = await sql.prepare(READ_STATE).bind(key).first<{ through_day: string; live_day: string; complete: number }>();
  if (!row) throw new Error("backfill state missing");
  return { through: String(row.through_day), live: String(row.live_day), complete: Number(row.complete) === 1 };
}

/** One group: the days after through_day up to `last`, in order, within the run's budget. */
async function backfillGroup(sql: SqlDb, bucket: RawBucket, group: number, last: string, budget: { rows: number; objects: number }, now: string) {
  const out = { days: 0, rows: 0, inserted: 0, waiting: 0, complete: false };
  const today = addDays(last, 1);
  const state = await stateOf(sql, group, today, now);
  out.complete = state.complete;
  if (state.through >= last) return out;
  const from = addDays(state.through, 1);
  const byDay = new Map<string, Listed[]>();
  for (const item of await listGroupRaw(bucket, group, from, last)) byDay.set(item.day, [...(byDay.get(item.day) ?? []), item]);
  for (let day = from; day <= last; day = addDays(day, 1)) {
    if (budget.rows <= 0) break;
    const items = (byDay.get(day) ?? []).sort((a, b) => a.seq - b.seq);
    if (items.length > budget.objects) { out.waiting++; break; }
    budget.objects -= items.length;
    const rows = (await readObjects(bucket, items)).flat();
    const statements = await rowStatements(sql, rows, group, { source: "backfill", now });
    const inserted = await writeStatements(sql, statements);
    await sql.prepare(ADVANCE).bind(String(group), day, inserted, now).run();
    budget.rows -= statements.length;
    out.days++;
    out.rows += statements.length;
    out.inserted += inserted;
    if (day >= state.live) out.complete = true;
  }
  return out;
}

/**
 * One run over CLOUD_GROUPS. Needs DB, SESSION_BUCKET and the groups. Never throws: a failure (0050/0051 not applied,
 * R2 or D1 down) is one `group_messages_backfill_failed` line and the next day's run starts from the same watermark.
 */
export async function backfillGroupMessages(env: BackfillEnv, now = Date.now(), log: Log = defaultLog, limits: { rows?: number; objects?: number } = {}): Promise<BackfillResult> {
  const groups = groupList(env.CLOUD_GROUPS);
  const result: BackfillResult = { status: "done", days: 0, rows: 0, inserted: 0, complete: 0, waiting: 0 };
  // Groups and the bucket first: an environment without cloud groups never touches DB here.
  if (!groups.length || !env.SESSION_BUCKET || !env.DB) return { ...result, status: "not_configured" };
  const sql = d1Sql(env.DB);
  const today = storeDayOf(new Date(now).toISOString());
  const stamp = new Date(now).toISOString();
  const budget = { rows: limits.rows ?? MAX_ROWS, objects: limits.objects ?? MAX_OBJECTS };
  for (const group of groups) {
    try {
      const one = await backfillGroup(sql, env.SESSION_BUCKET, group, addDays(today, -1), budget, stamp);
      result.days += one.days;
      result.rows += one.rows;
      result.inserted += one.inserted;
      result.waiting += one.waiting;
      if (one.complete) result.complete++;
    } catch (error) {
      result.status = "failed";
      log("group_messages_backfill_failed", { reason: error instanceof Error && /^[A-Za-z0-9_-]{1,40}$/.test(error.name) ? error.name : "Error" });
    }
  }
  log("group_messages_backfill", { status: result.status, days: result.days, rows: result.rows, inserted: result.inserted, complete: result.complete, groups: groups.length, waiting: result.waiting });
  return result;
}
