/**
 * #887/#1275: the group Worker's hourly Cron rolls cloud groups' R2 segments into session_daily_stats_by_group.
 * Off unless CLOUD_DAILY_STATS=on. The arithmetic is src/sessions/daily-stats-core.ts, the same functions the
 * origin calls. Reads go through listGroupRaw (a sealed day's history object plus any later part), not every
 * part of a sealed day. An older day with no history object yet is read from its parts too (it is not remembered, so
 * it is read again until the seal). A day with a member that has no pseudonym is skipped alone. One run reads at most MAX_OBJECTS. A day is replaced by the upsert, never added to
 * itself.
 * #1172 第 2 步: once every group is whole in D1 group_messages (0050, backfill complete), the rows come from there
 * (rollFromD1): a day's signature is its rows' count and newest seq per group instead of the seal, and a day is read
 * again only when that changed. Otherwise, or when D1 fails, R2 as before.
 */
import { createHash } from "node:crypto";
import { d1Sql, type SqlDb } from "../db/sql.js";
import { addDays, listGroupRaw, listHistoryDays, readD1Raw, readObjects, type D1Raw, type Listed, type RawBucket } from "../dashboard/cloud-projection.js";
import { dayStamps, groupsComplete } from "./group-messages.js";
import { BOT_SPEAKER, dashboardEligible, messageIdAsync, pseudonymHashAsync, pseudonymLabel, storeDayOf } from "../dashboard/message-rules.js";
import { desensitizeText } from "../dashboard/desensitize.js";
import type { SessionEntry } from "../session-types.js";
import { dedupeById, rollupMessages, type RollupMessage } from "../sessions/daily-stats-core.js";
import { upsertDailyRows, type DailyRow } from "../sessions/daily-stats-row.js";
import { contentGroups, type ContentJobEnv } from "./content-jobs.js";

/** Hourly, minute 7. Not on the minute-5 or minute-10 triggers. Staging and production both list it. */
export const DAILY_STATS_CRON = "7 * * * *";
/**
 * Store days ending today. /api/stats defaults to 30 days (daily-stats-read.ts); today is the 31st so the
 * chart's newest day is included.
 */
export const STATS_WINDOW_DAYS = 31;
/**
 * Objects fetched in one run. Paid Cron allows 10000 subrequests (Workers limits retrieved 2026-10-22) and 15
 * minutes of wall time; waiting on R2 is not CPU. A busier unsealed day waits
 * for its history object instead of being written from a prefix of its parts.
 */
export const MAX_OBJECTS = 2000;

const DAILY_STATS_SEEN_NS = "daily_stats_seen";
const UPSERT_SEEN = `INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('daily_stats_seen', ?, ?, ?)
ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
WHERE excluded.value <> kv_state.value`;
const SELECT_SEEN = `SELECT key AS day, value AS seal_sig FROM kv_state WHERE namespace = 'daily_stats_seen' AND key >= ? AND key <= ?`;
const IN_CHUNK = 80;

export interface DailyStatsEnv extends Pick<ContentJobEnv, "DB" | "CLOUD_GROUPS" | "DASHBOARD_GROUPS" | "DASHBOARD_PSEUDONYM_SECRET"> {
  SESSION_BUCKET?: RawBucket;
  /** "on": roll cloud groups into session_daily_stats_by_group. Anything else: the cron does nothing. */
  CLOUD_DAILY_STATS?: string;
}

export interface CloudRoll {
  rows: DailyRow[];
  /** Object keys fetched. A sealed day's parts are not here. */
  keys: string[];
  /** Days left unread because they did not fit in this run's object budget. */
  skipped: string[];
  /** Rows the upsert actually changed. A second run of an unchanged day is 0. */
  written: number;
  /** #1172 第 2 步: where the rows came from. With "d1", keys is empty. */
  source: "d1" | "r2";
  /** Days read whole but left out because a member who spoke that day has no pseudonym yet. Retried next run. */
  aliasMissing: string[];
}

type Log = (event: string, data: Record<string, number | string>) => void;
const defaultLog: Log = (event, data) => console.log(JSON.stringify({ event, ...data }));

export function dailyStatsOn(env: { CLOUD_DAILY_STATS?: string }): boolean {
  return (env.CLOUD_DAILY_STATS ?? "").trim().toLowerCase() === "on";
}

/** Hash of `group:upto` lines. Group ids are not stored; a later seal changes the hash. */
export function sealSig(uptos: ReadonlyMap<number, number>): string {
  const lines = [...uptos.entries()].sort((a, b) => a[0] - b[0]).map(([group, upto]) => `${group}:${upto}`);
  // "by-group" (#1275): rows written before the per-group table (0068) were remembered under the old hash, so those days are read once more.
  return createHash("sha256").update(["by-group", ...lines].join("\n")).digest("hex");
}

/** An error thrown by a call to the R2 bucket, marked at the call site (see fromR2). */
export class R2Error extends Error {
  constructor(readonly cause: unknown) {
    super("r2 call failed");
    this.name = "R2Error";
  }
}

/** Runs one R2 call; whatever it throws becomes an R2Error. Code around the call keeps its own errors. */
async function fromR2<T>(call: () => Promise<T>): Promise<T> {
  try { return await call(); } catch (error) { throw new R2Error(error); }
}

class PseudonymMissing extends Error {
  constructor() {
    super("pseudonym missing");
    this.name = "PseudonymMissing";
  }
}

/** Existing 群友N labels. Does not allocate: ingest already did, and a gap is retried next hour. */
async function speakersFromD1(sql: SqlDb, secret: string, userIds: readonly number[]): Promise<Map<number, string>> {
  const hashes = await Promise.all(userIds.map(async id => [id, await pseudonymHashAsync(secret, id)] as const));
  const byHash = new Map<string, number>();
  for (let i = 0; i < hashes.length; i += IN_CHUNK) {
    const chunk = hashes.slice(i, i + IN_CHUNK);
    const rows = await sql.prepare(`SELECT hash, seq FROM dashboard_pseudonyms WHERE hash IN (${chunk.map(() => "?").join(", ")})`).bind(...chunk.map(([, hash]) => hash)).all<{ hash: string; seq: number }>();
    for (const row of rows) byHash.set(String(row.hash), Number(row.seq));
  }
  const out = new Map<number, string>();
  for (const [id, hash] of hashes) {
    const seq = byHash.get(hash);
    if (seq !== undefined) out.set(id, pseudonymLabel(seq));
  }
  return out;
}

async function readSeen(sql: SqlDb, from: string, to: string): Promise<Map<string, string>> {
  const rows = await sql.prepare(SELECT_SEEN).bind(from, to).all<{ day: string; seal_sig: string }>();
  return new Map(rows.map(row => [String(row.day), String(row.seal_sig)]));
}

/**
 * Dashboard messages for the entries listGroupRaw returned, in that order. Same id, speaker and desensitized
 * text as toDashMessage. `groups` is the public-group list (DASHBOARD_GROUPS on the Worker).
 */
export async function messagesFromEntries(entries: readonly SessionEntry[], groups: readonly number[], speakerOf: (userId: number) => string | Promise<string>): Promise<RollupMessage[]> {
  const out: RollupMessage[] = [];
  for (const entry of entries) {
    if (!dashboardEligible(entry, groups)) continue;
    const speaker = entry.role === "bot" ? BOT_SPEAKER : await speakerOf(entry.userId);
    out.push({
      id: await messageIdAsync(entry),
      t: entry.t,
      role: entry.role,
      speaker,
      text: desensitizeText(entry.text),
      groupId: entry.groupId,
    });
  }
  return dedupeById(out);
}

/**
 * Roll `groups` from `fromDay`..today. Older days whose history-object sequences are already in
 * session_daily_stats_seen are not fetched. Today and yesterday always are. A day that does not fit in
 * `maxObjects` is skipped whole: a prefix of its parts is not written. With `sql`, the rows are upserted
 * and the days that were fully read and sealed are remembered. `loadSpeakers` resolves every user id in
 * one batch; `speakerOf` is the per-id path the offline comparison uses.
 */
export interface RollOptions {
  bucket: RawBucket;
  groups: readonly number[];
  now?: number;
  speakerOf?: (userId: number) => string | Promise<string>;
  loadSpeakers?: (userIds: readonly number[]) => Promise<ReadonlyMap<number, string>>;
  sql?: SqlDb;
  maxObjects?: number;
  windowDays?: number;
  /** `group_messages_read_failed` when the D1 read fails and R2 is read instead (counts and error names only). */
  log?: Log;
}

/** The rollup of entries read whole for `readDays`; with `sql`, upserted and `remember`'s days marked as seen. */
async function finishRoll(opts: RollOptions, groups: readonly number[], now: number, entries: readonly SessionEntry[], readDays: readonly string[], remember: ReadonlyMap<string, string>): Promise<{ rows: DailyRow[]; written: number; aliasMissing: string[] }> {
  const allowed = new Set(readDays);
  const aliasMissing = new Set<string>();
  const speakerOf = opts.loadSpeakers ? await speakersFor(entries, groups, opts.loadSpeakers, aliasMissing) : opts.speakerOf;
  if (!speakerOf) throw new Error("daily stats: no speaker source");
  // One member without a pseudonym spoils only the days they spoke on; the other days are still written.
  // An entry can sit in an object read for another day; only a day this run read whole can be missing (#1275).
  for (const day of [...aliasMissing]) {
    if (!allowed.has(day)) aliasMissing.delete(day);
    else allowed.delete(day);
  }
  // The store day is the message time, not the segment key. A row only counts for a day this run read whole.
  const messages = (await messagesFromEntries(entries, groups, speakerOf)).filter(m => allowed.has(storeDayOf(m.t)));
  const rows = rollupMessages(messages, now);
  let written = 0;
  if (opts.sql) {
    written = await upsertDailyRows(opts.sql, rows);
    const updatedAt = new Date(now).toISOString();
    const statements = [...remember].filter(([day]) => !aliasMissing.has(day)).map(([day, sig]) => opts.sql!.prepare(UPSERT_SEEN).bind(day, sig, updatedAt));
    if (statements.length) await opts.sql.batch(statements);
  }
  return { rows, written, aliasMissing: [...aliasMissing].sort() };
}

/**
 * A D1 day signature for session_daily_stats_seen.seal_sig (64 hex, 0047): sha256 of "d1" and the sorted
 * `group:count:newest-seq` lines. A seal's sealSig hashes `group:upto` lines only, so the two never match and the
 * first D1 run reads each remembered day once more.
 */
export function d1DaySig(lines: readonly string[]): string {
  return createHash("sha256").update(["d1", "by-group", ...[...lines].sort()].join("\n")).digest("hex");
}

/**
 * #1172 第 2 步: the roll from D1, or undefined when a group is not whole there yet, a row was cut at 20000 characters,
 * or D1 fails (the caller reads R2). Today and yesterday are always read; an older day only when its signature (every
 * group's count:newest-seq of the day, flagged rows too) differs from session_daily_stats_seen. A day without rows has
 * no signature and no row, as a day without a history object on R2. There is no object budget: each day is one query
 * per group.
 */
async function rollFromD1(opts: RollOptions, sql: SqlDb, groups: readonly number[], now: number, days: readonly string[], seen: ReadonlyMap<string, string>): Promise<CloudRoll | undefined> {
  const today = days[days.length - 1], yesterday = addDays(today, -1);
  const d1: D1Raw = { sql, reader: "daily_stats", ...(opts.log ? { log: opts.log } : {}) };
  const sorted = [...new Set(groups)].sort((a, b) => a - b);
  const sigs = new Map<string, string>();
  try {
    if (!await groupsComplete(sql, sorted)) return undefined;
    const lines = new Map<string, string[]>();
    for (const group of sorted) for (const [day, stamp] of await dayStamps(sql, group, days[0], days[days.length - 1])) lines.set(day, [...(lines.get(day) ?? []), `${group}:${stamp}`]);
    for (const [day, list] of lines) sigs.set(day, d1DaySig(list));
  } catch (error) {
    opts.log?.("group_messages_read_failed", { reader: d1.reader, name: error instanceof Error && /^[A-Za-z0-9_-]{1,40}$/.test(error.name) ? error.name : "Error" });
    return undefined;
  }
  const live = (day: string) => day === today || day === yesterday;
  const readDays = days.filter(day => live(day) || (sigs.has(day) && seen.get(day) !== sigs.get(day)));
  const entries: SessionEntry[] = [];
  for (const day of readDays) {
    const rows = await readD1Raw(d1, sorted, day, day);
    if (!rows) return undefined;
    entries.push(...rows);
  }
  const remember = new Map(readDays.filter(day => sigs.has(day)).map(day => [day, sigs.get(day)!]));
  const { rows, written, aliasMissing } = await finishRoll(opts, sorted, now, entries, readDays, remember);
  return { rows, keys: [], skipped: [], written, source: "d1", aliasMissing };
}

export async function rollCloudSessions(opts: RollOptions): Promise<CloudRoll> {
  const now = opts.now ?? Date.now();
  const maxObjects = opts.maxObjects ?? MAX_OBJECTS;
  const windowDays = opts.windowDays ?? STATS_WINDOW_DAYS;
  const groups = [...opts.groups];
  const today = storeDayOf(new Date(now).toISOString());
  const from = addDays(today, 1 - windowDays);
  const yesterday = addDays(today, -1);
  const days = Array.from({ length: windowDays }, (_, i) => addDays(from, i));
  const seen = opts.sql ? await readSeen(opts.sql, from, today) : new Map<string, string>();
  if (opts.sql) {
    const d1 = await rollFromD1(opts, opts.sql, groups, now, days, seen);
    if (d1) return d1;
  }
  const history = new Map<number, Awaited<ReturnType<typeof listHistoryDays>>>();
  for (const group of groups) history.set(group, await fromR2(() => listHistoryDays(opts.bucket, group, from, today)));

  const uptosFor = (day: string) => {
    const uptos = new Map<number, number>();
    for (const group of groups) {
      const hit = history.get(group)?.get(day);
      if (hit) uptos.set(group, hit.upto);
    }
    return uptos;
  };

  const chosen: string[] = [];
  for (const day of days) {
    const live = day === today || day === yesterday;
    const uptos = uptosFor(day);
    // A sealed day already rolled is skipped. An older day with no history object yet is read from its parts: its
    // rows are not remembered, so it is read again until the seal replaces its parts.
    if (!live && uptos.size > 0 && seen.get(day) === sealSig(uptos)) continue;
    chosen.push(day);
  }
  // Yesterday and today first: the chart's newest days must not be squeezed out when old unsealed days (the seal job
  // down for long) fill the budget (#1275). Then sealed backfill, then older unsealed days.
  const older = chosen.filter(day => day !== today && day !== yesterday);
  const order = [
    ...[yesterday, today].filter(day => chosen.includes(day)),
    ...older.filter(day => uptosFor(day).size > 0),
    ...older.filter(day => uptosFor(day).size === 0),
  ];

  let budget = maxObjects;
  const toRead: Listed[] = [];
  const readDays: string[] = [];
  const skipped: string[] = [];
  for (const day of order) {
    const listed: Listed[] = [];
    for (const group of groups) listed.push(...await fromR2(() => listGroupRaw(opts.bucket, group, day, day)));
    if (listed.length > budget) { skipped.push(day); continue; }
    budget -= listed.length;
    toRead.push(...listed);
    readDays.push(day);
  }

  const entries: SessionEntry[] = [];
  for (const rows of await fromR2(() => readObjects(opts.bucket, toRead))) entries.push(...rows);
  const remember = new Map(readDays.filter(day => {
    const uptos = uptosFor(day);
    if (uptos.size === 0) return false;
    const listed = toRead.filter(item => item.day === day);
    for (const group of groups) {
      const items = listed.filter(item => item.group === group);
      if (items.length && !uptos.has(group)) return false;
    }
    return true;
  }).map(day => [day, sealSig(uptosFor(day))]));
  const { rows, written, aliasMissing } = await finishRoll(opts, groups, now, entries, readDays, remember);
  return { rows, keys: toRead.map(item => item.key), skipped, written, source: "r2", aliasMissing };
}

export interface DailyStatsRun {
  /** "not_configured": a switch, binding or group list is missing. "failed": the run threw; `reason` says which kind. */
  status: "not_configured" | "done" | "pseudonym_missing" | "failed";
  reason?: string;
  days?: number;
  written?: number;
  skipped?: number;
  aliasMissing?: number;
  objects?: number;
}

/** A short, text-free class for a thrown error: log it, never the message (it can carry SQL or object keys). */
export function failureReason(error: unknown): string {
  // The source is where the error was thrown (an R2 call), never words in its message: a native R2 error has a
  // plain name, and a bug that mentions "bucket" in its text is not R2's (#1275).
  if (error instanceof R2Error) return "r2_error";
  const text = error instanceof Error ? error.message : String(error);
  if (/no such table|no such column/i.test(text)) return "d1_schema_missing";
  if (/D1_|SQLITE|d1 /i.test(text)) return "d1_error";
  return error instanceof Error && error.name ? error.name : "error";
}

/**
 * One scheduled run. Logs counts only. Returns undefined when the switch is off (the cron still fires).
 * Throws nothing: the next hour retries. A missing pseudonym writes nothing, so a partial day is not stored.
 */
export async function runDailyStatsJob(env: DailyStatsEnv, now = Date.now(), log: Log = defaultLog): Promise<DailyStatsRun | undefined> {
  if (!dailyStatsOn(env)) return undefined;
  const groups = contentGroups({ CLOUD_GROUPS: env.CLOUD_GROUPS, DASHBOARD_GROUPS: env.DASHBOARD_GROUPS });
  if (!env.DB || !env.SESSION_BUCKET || !groups.length) {
    log("cloud_daily_stats", { status: "not_configured" });
    return { status: "not_configured" };
  }
  try {
    const sql = d1Sql(env.DB);
    const secret = env.DASHBOARD_PSEUDONYM_SECRET;
    const result = await rollCloudSessions({
      bucket: env.SESSION_BUCKET,
      groups,
      now,
      sql,
      log,
      loadSpeakers: async (userIds) => {
        if (!userIds.length) return new Map();
        if (!secret) throw new PseudonymMissing();
        return speakersFromD1(sql, secret, userIds);
      },
    });
    const status = result.aliasMissing.length ? "pseudonym_missing" : "done";
    const counts = { days: result.rows.length, written: result.written, skipped: result.skipped.length, aliasMissing: result.aliasMissing.length, objects: result.keys.length };
    log("cloud_daily_stats", { status, ...counts, source: result.source });
    return { status, ...counts };
  } catch (error) {
    if (error instanceof PseudonymMissing) {
      log("cloud_daily_stats_failed", { status: "pseudonym_missing", reason: "secret_missing" });
      return { status: "pseudonym_missing", reason: "secret_missing" };
    }
    const reason = failureReason(error);
    log("cloud_daily_stats_failed", { status: "failed", reason });
    return { status: "failed", reason };
  }
}

/** One D1 lookup for every user id in this run, then a sync label. A user id without a row marks its days in `missing`. */
async function speakersFor(entries: readonly SessionEntry[], groups: readonly number[], load: (userIds: readonly number[]) => Promise<ReadonlyMap<number, string>>, missing: Set<string>): Promise<(userId: number) => string> {
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const entry of entries) {
    if (!dashboardEligible(entry, groups) || entry.role === "bot" || seen.has(entry.userId)) continue;
    seen.add(entry.userId);
    ids.push(entry.userId);
  }
  const labels = await load(ids);
  for (const entry of entries) {
    if (!dashboardEligible(entry, groups) || entry.role === "bot" || labels.has(entry.userId)) continue;
    missing.add(storeDayOf(entry.t));
  }
  return (userId) => labels.get(userId) ?? "";
}
