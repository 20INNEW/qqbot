/**
 * Consecutive ingest failures and an @ with no settlement (#1019).
 * Counts live in D1, not in the group object's storage.
 * The minute cron on the group Worker calls checkMentionSilence. Payloads and logs never carry a
 * group number, a QQ number, a message id or message text.
 */
import { d1Sql, type D1Like, type SqlDb } from "../db/sql.js";
import { casKv, deleteKvIf, getKvEntry, setKvIfAbsent } from "../db/kv-state.js";
import {
  ALERT_COOLDOWN_MS, DELIVERY_FAILURE_TYPE, DELIVERY_RECOVERED_TYPE, INGEST_STREAK_TYPE, MENTION_SILENCE_TYPE, deliverAlert, deliveryFailureDetail, deliveryRecoveredDetail, ingestStreakDetail, mentionSilenceDetail,
  type AlertDeps, type AlertEnv,
} from "./alert.js";

export const DEFAULT_INGEST_FAIL_STREAK = 5;
export const DEFAULT_MENTION_SILENCE_MINUTES = 10;
export const DEFAULT_DELIVERY_FAIL_PERCENT = 20;
/** Answers in the window below which a rate means nothing (one failure out of two is not an incident). */
export const DELIVERY_MIN_ANSWERS = 10;
const MAX_MIN_ANSWERS = 1000;
/** A 5xx webhook answer is retried this many times (alert.ts ALERT_RETRY_BACKOFF_MS), then given up until the next minute. */
export const DELIVERY_WEBHOOK_RETRIES = 2;
export const DELIVERY_WINDOW_MINUTES = 30;
const MAX_STREAK = 1000;
const MAX_SILENCE_MINUTES = 24 * 60;

const GROUP_ID = /^[1-9][0-9]{0,18}$/;
const TURN_ID = /^[A-Za-z0-9_-]{1,80}$/;

export interface WatchEnv extends AlertEnv {
  DB?: D1Like;
  /** Console variable. Consecutive group_ingest_failed before one alert. Default 5. */
  GROUP_INGEST_FAIL_STREAK?: string;
  /** Console variable. Minutes an accepted @ may go without settlement. Default 10. */
  GROUP_MENTION_SILENCE_MINUTES?: string;
  /** Console variable. Percent of answers in the last 30 minutes not confirmed sent before one alert. Default 20. */
  GROUP_DELIVERY_FAIL_PERCENT?: string;
  /** Console variable. Fewest answers in the window before the rate counts. Default 10. */
  GROUP_DELIVERY_MIN_ANSWERS?: string;
}

export interface WatchDeps extends AlertDeps {
  sql?: SqlDb;
  /** When set, the webhook POST is not awaited (the object's waitUntil). */
  schedule?: (work: Promise<unknown>) => void;
}

export function positiveInt(raw: unknown, fallback: number, max: number): number {
  const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  if (!text) return fallback;
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : fallback;
}

export function watchSettings(env: WatchEnv = {}): { streak: number; silenceMs: number } {
  return {
    streak: positiveInt(env.GROUP_INGEST_FAIL_STREAK, DEFAULT_INGEST_FAIL_STREAK, MAX_STREAK),
    silenceMs: positiveInt(env.GROUP_MENTION_SILENCE_MINUTES, DEFAULT_MENTION_SILENCE_MINUTES, MAX_SILENCE_MINUTES) * 60_000,
  };
}

function groupKey(value: string): string | undefined {
  return GROUP_ID.test(value) ? value : undefined;
}

function turnKey(value: string): string | undefined {
  return TURN_ID.test(value) ? value : undefined;
}

function sqlReason(error: unknown): "no_table" | "sql" {
  return /no such table/i.test(String((error as { message?: unknown })?.message ?? "")) ? "no_table" : "sql";
}

type Log = (event: string, data: Record<string, unknown>) => void;

const ALERT_STATE_NS = "group_alert_state";
const MENTION_WATCH_NS = "mention_watch";

function watchKey(groupId: string, turnId: string): string {
  return `${groupId}:${turnId}`;
}

export class GroupWatch {
  /** This process has seen a successful clear, so later successes need no write. */
  private knownZero = false;
  private readonly reported = new Set<string>();
  private readonly sql: SqlDb | undefined;

  constructor(sql: SqlDb | undefined, private readonly env: WatchEnv, private readonly deps: WatchDeps = {}) {
    this.sql = sql;
  }

  /** A stored row, or a thrown write (`stored` omitted). Never throws. */
  async onIngest(groupId: number, stored: { raw: number; dashboard: number } | undefined): Promise<void> {
    const id = groupKey(String(groupId));
    if (!id) return;
    if (stored && (stored.raw > 0 || stored.dashboard > 0)) await this.ingestOk(id);
    else if (!stored) await this.ingestFailed(id);
  }

  /** The router accepted an @ (claim created). */
  async opened(groupId: string, turnId: string): Promise<void> {
    const id = groupKey(groupId);
    const turn = turnKey(turnId);
    const sql = this.sql;
    if (!id || !turn || !sql) return;
    const now = this.now();
    try {
      await sql.prepare(
        `INSERT INTO kv_state (namespace, key, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(namespace, key) DO NOTHING`,
      ).bind(MENTION_WATCH_NS, watchKey(id, turn), String(now), new Date(now).toISOString()).run();
    } catch (error) { this.fail(error); }
  }

  /** group_turn_result, or any other in-process ending of this turn. */
  async settled(groupId: string, turnId: string): Promise<void> {
    const id = groupKey(groupId);
    const turn = turnKey(turnId);
    const sql = this.sql;
    if (!id || !turn || !sql) return;
    try {
      await sql.prepare(`DELETE FROM kv_state WHERE namespace = ? AND key = ?`).bind(MENTION_WATCH_NS, watchKey(id, turn)).run();
    } catch (error) { this.fail(error); }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private fail(error: unknown): void {
    const reason = sqlReason(error);
    if (this.reported.has(reason)) return;
    this.reported.add(reason);
    this.deps.log?.("group_alert_unavailable", { reason });
  }

  private async ingestOk(id: string): Promise<void> {
    const sql = this.sql;
    if (!sql || this.knownZero) return;
    const now = this.now();
    try {
      await sql.prepare(
        `UPDATE kv_state
         SET value = json_set(value, '$.ingest_failures', 0, '$.ingest_alerted_at', NULL, '$.updated_at', ?),
             updated_at = ?
         WHERE namespace = ? AND key = ?
           AND COALESCE(CAST(json_extract(value, '$.ingest_failures') AS INTEGER), 0) > 0`,
      ).bind(now, new Date(now).toISOString(), ALERT_STATE_NS, id).run();
      this.knownZero = true;
    } catch (error) { this.fail(error); }
  }

  private async ingestFailed(id: string): Promise<void> {
    const sql = this.sql;
    if (!sql) return;
    this.knownZero = false;
    const now = this.now();
    const nowIso = new Date(now).toISOString();
    const streak = watchSettings(this.env).streak;
    try {
      const row = await sql.prepare(
        `INSERT INTO kv_state (namespace, key, value, updated_at)
         VALUES (?, ?, json_object('ingest_failures', 1, 'ingest_alerted_at', NULL, 'mention_alerted_at', NULL, 'updated_at', ?), ?)
         ON CONFLICT(namespace, key) DO UPDATE SET
           value = json_set(
             kv_state.value,
             '$.ingest_failures', COALESCE(CAST(json_extract(kv_state.value, '$.ingest_failures') AS INTEGER), 0) + 1,
             '$.updated_at', ?
           ),
           updated_at = excluded.updated_at
         RETURNING
           COALESCE(CAST(json_extract(value, '$.ingest_failures') AS INTEGER), 0) AS ingest_failures,
           json_extract(value, '$.ingest_alerted_at') AS ingest_alerted_at`,
      ).bind(ALERT_STATE_NS, id, now, nowIso, now).first<{ ingest_failures: number; ingest_alerted_at: number | null }>();
      if (!row || row.ingest_failures < streak || row.ingest_alerted_at != null) return;
      const claimed = await sql.prepare(
        `UPDATE kv_state
         SET value = json_set(value, '$.ingest_alerted_at', ?, '$.updated_at', ?),
             updated_at = ?
         WHERE namespace = ? AND key = ?
           AND COALESCE(CAST(json_extract(value, '$.ingest_failures') AS INTEGER), 0) >= ?
           AND json_extract(value, '$.ingest_alerted_at') IS NULL`,
      ).bind(now, now, nowIso, ALERT_STATE_NS, id, streak).run();
      if (claimed.changes !== 1) return;
      const send = async () => {
        const ok = await deliverAlert(this.env, INGEST_STREAK_TYPE, ingestStreakDetail(this.env, row.ingest_failures), "ingest_streak", this.deps, now);
        if (!ok) {
          await sql.prepare(
            `UPDATE kv_state
             SET value = json_set(value, '$.ingest_alerted_at', NULL)
             WHERE namespace = ? AND key = ?
               AND json_extract(value, '$.ingest_alerted_at') = ?`,
          ).bind(ALERT_STATE_NS, id, now).run();
        }
      };
      if (this.deps.schedule) this.deps.schedule(send().catch(() => undefined));
      else await send();
    } catch (error) { this.fail(error); }
  }
}

/**
 * Mentions still open after N minutes. One webhook for every group that is due and outside the
 * 30 minute cooldown. A failed POST puts the rows back. Never throws.
 */
export async function checkMentionSilence(env: WatchEnv, deps: WatchDeps = {}): Promise<void> {
  const sql = deps.sql ?? (env.DB ? d1Sql(env.DB) : undefined);
  if (!sql) return;
  const now = deps.now?.() ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const silenceMs = watchSettings(env).silenceMs;
  const cutoff = now - silenceMs;
  const log: Log = deps.log ?? (() => {});
  let dueRows: { key: string }[];
  try {
    // Searches only the open mention_watch namespace via kv_state PK (namespace=?).
    dueRows = await sql.prepare(
      `SELECT key FROM kv_state WHERE namespace = ? AND CAST(value AS INTEGER) <= ?`,
    ).bind(MENTION_WATCH_NS, cutoff).all<{ key: string }>();
  } catch (error) {
    log("group_alert_unavailable", { reason: sqlReason(error) });
    return;
  }
  const ready: string[] = [];
  const seen = new Set<string>();
  try {
    for (const row of dueRows) {
      const sep = row.key.indexOf(":");
      const id = sep > 0 ? groupKey(row.key.slice(0, sep)) : undefined;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const state = await sql.prepare(
        `SELECT json_extract(value, '$.mention_alerted_at') AS mention_alerted_at FROM kv_state WHERE namespace = ? AND key = ?`,
      ).bind(ALERT_STATE_NS, id).first<{ mention_alerted_at: number | null }>();
      const at = state?.mention_alerted_at;
      if (typeof at === "number" && now - at < ALERT_COOLDOWN_MS) continue;
      ready.push(id);
    }
    if (!ready.length) return;
    const removed: { group_id: string; key: string; accepted_at: number }[] = [];
    for (const id of ready) {
      // Range bounds on kv_state PK (':' = 0x3a, ';' = 0x3b).
      const rows = await sql.prepare(
        `DELETE FROM kv_state WHERE namespace = ? AND key >= ? AND key < ? AND CAST(value AS INTEGER) <= ?
         RETURNING key, CAST(value AS INTEGER) AS accepted_at`,
      ).bind(MENTION_WATCH_NS, `${id}:`, `${id};`, cutoff).all<{ key: string; accepted_at: number }>();
      for (const deleted of rows) removed.push({ group_id: id, key: deleted.key, accepted_at: Number(deleted.accepted_at) });
    }
    if (!removed.length) return;
    const ok = await deliverAlert(
      env, MENTION_SILENCE_TYPE, mentionSilenceDetail(env, silenceMs / 60_000), "mention_silence",
      { fetch: deps.fetch, log, now: () => now }, now,
    );
    if (!ok) {
      await sql.batch(removed.map(row => sql.prepare(
        `INSERT INTO kv_state (namespace, key, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(namespace, key) DO NOTHING`,
      ).bind(MENTION_WATCH_NS, row.key, String(row.accepted_at), new Date(row.accepted_at).toISOString())));
      return;
    }
    const groups = [...new Set(removed.map(row => row.group_id))];
    await sql.batch(groups.map(id => sql.prepare(
      `INSERT INTO kv_state (namespace, key, value, updated_at)
       VALUES (?, ?, json_object('ingest_failures', 0, 'ingest_alerted_at', NULL, 'mention_alerted_at', ?, 'updated_at', ?), ?)
       ON CONFLICT(namespace, key) DO UPDATE SET
         value = json_set(kv_state.value, '$.mention_alerted_at', ?, '$.updated_at', ?),
         updated_at = excluded.updated_at`,
    ).bind(ALERT_STATE_NS, id, now, now, nowIso, now, now)));
  } catch (error) {
    log("group_alert_unavailable", { reason: sqlReason(error) });
  }
}

/**
 * #1463: the share of generated answers whose delivery is not `sent` (failed or uncertain) over the last
 * DELIVERY_WINDOW_MINUTES, from group_agent_turns, all groups together. At least DELIVERY_MIN_ANSWERS answers
 * and GROUP_DELIVERY_FAIL_PERCENT (default 20) are needed, then one webhook per 30 minutes (cooldown in D1).
 * A failed POST leaves the cooldown unset. Fixed text and counts only. Never throws.
 */
export async function checkDeliveryFailureRate(env: WatchEnv, deps: WatchDeps = {}): Promise<void> {
  const sql = deps.sql ?? (env.DB ? d1Sql(env.DB) : undefined);
  if (!sql) return;
  const now = deps.now?.() ?? Date.now();
  const log: Log = deps.log ?? (() => {});
  const percent = positiveInt(env.GROUP_DELIVERY_FAIL_PERCENT, DEFAULT_DELIVERY_FAIL_PERCENT, 100);
  const minAnswers = positiveInt(env.GROUP_DELIVERY_MIN_ANSWERS, DELIVERY_MIN_ANSWERS, MAX_MIN_ANSWERS);
  const alertDeps = { fetch: deps.fetch, log, now: () => now, retries: DELIVERY_WEBHOOK_RETRIES, sleep: deps.sleep };
  const since = new Date(now - DELIVERY_WINDOW_MINUTES * 60_000).toISOString();
  // `day` is the indexed column; one day earlier covers a window that crosses midnight in either zone.
  const day = new Date(now - DELIVERY_WINDOW_MINUTES * 60_000 - 86_400_000).toISOString().slice(0, 10);
  try {
    const row = await sql.prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN delivery <> 'sent' THEN 1 ELSE 0 END), 0) AS bad
       FROM group_agent_turns WHERE day >= ? AND at >= ? AND delivery IS NOT NULL`,
    ).bind(day, since).first<{ total: number; bad: number }>();
    const total = Number(row?.total ?? 0);
    const bad = Number(row?.bad ?? 0);
    const DELIVERY_ALERT_NS = "group_delivery_alert";
    const DELIVERY_ALERT_KEY = "default";
    const entry = await getKvEntry(sql, DELIVERY_ALERT_NS, DELIVERY_ALERT_KEY);
    let at: number | undefined;
    if (entry) {
      try {
        const parsed = JSON.parse(entry.value) as { alerted_at?: unknown };
        if (typeof parsed?.alerted_at === "number" && Number.isFinite(parsed.alerted_at)) at = parsed.alerted_at;
      } catch { at = undefined; }
    }
    const enough = total >= minAnswers;
    if (!enough || bad * 100 < percent * total) {
      // Recovery: an alert is outstanding and the rate is now measured and under the line (or nobody is being answered).
      if (entry && typeof at === "number" && (total === 0 || (enough && bad * 100 < percent * total))) {
        // Delete the row first (compare-and-set on exact stored value) so two minute ticks send one notice.
        const cleared = await deleteKvIf(sql, DELIVERY_ALERT_NS, DELIVERY_ALERT_KEY, entry.value);
        if (!cleared) return;
        const sent = await deliverAlert(env, DELIVERY_RECOVERED_TYPE, deliveryRecoveredDetail(env, bad, total, DELIVERY_WINDOW_MINUTES), "delivery_recovered", alertDeps, now);
        // A failed notice puts the row back so the next minute tries again.
        if (!sent) await setKvIfAbsent(sql, DELIVERY_ALERT_NS, DELIVERY_ALERT_KEY, entry.value, entry.updated_at);
      }
      return;
    }
    if (typeof at === "number" && now - at < ALERT_COOLDOWN_MS) return;
    // Claim the cooldown before the POST so two minute ticks never send twice; the row still holding `entry.value` is the compare-and-set.
    const nextValue = JSON.stringify({ alerted_at: now });
    const nextUpdatedAt = new Date(now).toISOString();
    const claimed = entry
      ? await casKv(sql, DELIVERY_ALERT_NS, DELIVERY_ALERT_KEY, entry.value, nextValue, nextUpdatedAt)
      : await setKvIfAbsent(sql, DELIVERY_ALERT_NS, DELIVERY_ALERT_KEY, nextValue, nextUpdatedAt);
    if (!claimed) return;
    const ok = await deliverAlert(
      env, DELIVERY_FAILURE_TYPE, deliveryFailureDetail(env, bad, total, DELIVERY_WINDOW_MINUTES), "delivery_failure", alertDeps, now,
    );
    if (!ok) {
      // A failed POST gives the claim back so the next minute tries again.
      if (!entry) await deleteKvIf(sql, DELIVERY_ALERT_NS, DELIVERY_ALERT_KEY, nextValue);
      else await casKv(sql, DELIVERY_ALERT_NS, DELIVERY_ALERT_KEY, nextValue, entry.value, entry.updated_at);
    }
  } catch (error) {
    log("group_alert_unavailable", { reason: sqlReason(error) });
  }
}
