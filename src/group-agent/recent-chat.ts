/**
 * A cloud group turn's background, the bot's way (#873): the group's recent messages (config recentGroupMessages,
 * 8 on the bot) and the bot's own recent answers in the group (2), framed by src/group-context-text.ts.
 * #1172: with D1 and a group whose R2 backfill is complete (group_messages_backfill.complete, as history_search), the
 * rows come from group_messages: today's and yesterday's store days, the current conversation epoch only (a reset
 * leaves older chat out; a backfilled row, epoch unknown, counts only while the group has never been reset).
 * Otherwise, or when D1 fails, the R2 path of #873 runs unchanged: the group's raw archive (cloud-groups/<group>/,
 * written by /ingest and by delivered answers), read newest segment first until there are enough. Segments never
 * change, so the isolate's segment cache (readObject) keeps later turns to the new ones. No Node imports: the Worker
 * bundles this file.
 */
import type { ContextLine } from "../context-assembly.js";
import type { SqlDb } from "../db/sql.js";
import { RECENT_ANSWERS_LABEL, recentAnswersText, recentChatText } from "../group-context-text.js";
import { jevDerived } from "../jev-boundary.js";
import { auditOnlyRow } from "../dashboard/message-rules.js";
import { addDays, listKeys, readObject, type RawBucket } from "../dashboard/cloud-projection.js";
import { STORE_TIME_ZONE, storeDayOf } from "../dashboard/message-rules.js";
import { endOfDayIn, instantAt } from "../report-calendar.js";
import type { SessionEntry } from "../session-types.js";
import { recentGroupMessages } from "./group-messages.js";
import { validTimeZone } from "../turn-time.js";

/** #1718: 40 recent group messages (~1,350 chars in production) so active multi-person threads are not cut after 2 minutes. */
export const RECENT_GROUP_MESSAGES = 40;
/** The bot keeps its last two answers (src/handler.ts getGroupAnswers). */
export const RECENT_ANSWERS = 2;
/** Segment reads per turn at most on the legacy R2 path. */
export const MAX_SEGMENT_READS = 80;
const BATCH = 8;

export interface RecentGroup {
  /** The group lines, the current message left out; "" when there are none. */
  chat: string;
  /** The bot's answers, already framed; "" when there are none or all are shown with their question. */
  answers: string;
}

export interface RecentInput { groupId: string; turnId: string; now: number; zone?: string; shown: ReadonlySet<string> }

/** What both readers hand to the framing: a row's time, speaker, nickname, text and QQ message id or turn. */
interface RecentRow { t: string; userId: number | string; nick?: string; text: string; turnId?: string }

const userLine = (e: RecentRow): ContextLine => ({ userId: Number(e.userId), text: `${e.nick ?? e.userId}(${e.userId}): ${e.text}`, turnId: e.turnId, time: Date.parse(e.t) });
const EMPTY: RecentGroup = { chat: "", answers: "" };

/** `users` and `answers` newest first, as both readers collect them. */
function framed(users: readonly RecentRow[], answers: readonly RecentRow[], input: Pick<RecentInput, "turnId" | "shown" | "now" | "zone">): RecentGroup {
  // #1152: every line and answer carries its time, rendered at this turn's clock.
  const clock = { now: input.now, zone: validTimeZone(input.zone) };
  // Like the bot: the last eight rows include the current message, which is then left out by its id.
  const chat = recentChatText(users.slice(0, RECENT_GROUP_MESSAGES).reverse().map(userLine), input.turnId, clock).text;
  const said = recentAnswersText(answers.slice(0, RECENT_ANSWERS).reverse().map(e => ({ userId: Number(e.userId), text: e.text, turnId: e.turnId, time: Date.parse(e.t) })), input.shown, clock).text;
  return { chat, answers: said ? RECENT_ANSWERS_LABEL + said : "" };
}

/**
 * The same rows the bot keeps in its caches: user rows with text that are not private knowledge, and answers whose
 * delivery is confirmed (the bot's default leaves uncertain answers out). JEV rows stay out, as in every cloud reader.
 */
const wantedUser = (e: SessionEntry) => e.kind === "group" && e.role === "user" && !!e.text && !e.privateKnowledge && !jevDerived(e);
const wantedAnswer = (e: SessionEntry) => e.kind === "group" && e.role === "bot" && !!e.text && !e.privateKnowledge && !auditOnlyRow(e) &&
  (e.outcome === undefined || e.outcome === "answer") && e.delivery !== "uncertain" && !jevDerived(e);

/** The R2 reader (#873). */
export async function recentGroup(bucket: RawBucket, input: RecentInput): Promise<RecentGroup> {
  const group = Number(input.groupId);
  const today = storeDayOf(new Date(input.now).toISOString());
  if (today === "invalid") return EMPTY;
  const listed = (await listKeys(bucket, group, addDays(today, -1), today))
    .sort((a, b) => b.day.localeCompare(a.day) || b.seq - a.seq);
  const users: SessionEntry[] = [];
  const answers: SessionEntry[] = [];
  const limit = listed.slice(0, MAX_SEGMENT_READS);
  for (let i = 0; i < limit.length && (users.length < RECENT_GROUP_MESSAGES || answers.length < RECENT_ANSWERS); i += BATCH) {
    const batch = await Promise.all(limit.slice(i, i + BATCH).map(item => readObject(bucket, item)));
    for (const rows of batch) {
      for (const e of [...rows].reverse()) {
        if (Number(e.groupId) !== group) continue;
        if (users.length < RECENT_GROUP_MESSAGES && wantedUser(e)) users.push(e);
        else if (answers.length < RECENT_ANSWERS && wantedAnswer(e)) answers.push(e);
      }
    }
  }
  return framed(users, answers, input);
}

/**
 * #1172: whether every cloud row of the group is in D1 (the backfill reached the dual write), and the group's
 * conversation epoch now (no row = 0, as session-store.ts and the dual write read it). One read for both.
 */
export const RECENT_STATE_SQL = `SELECT (SELECT CAST(json_extract(value, '$.complete') AS INTEGER) FROM kv_state WHERE namespace = 'group_messages_backfill' AND key = ?) AS complete,
  coalesce((SELECT CAST(value AS INTEGER) FROM kv_state WHERE namespace = 'conversation_epochs' AND key = ?), 0) AS epoch`;

let windowMemo: { today: string; since: string; until: string } | undefined;
/** Yesterday 00:00 to the end of today on the store calendar: the two days the R2 reader lists. */
function storeWindow(today: string): { since: string; until: string } {
  if (windowMemo?.today !== today) windowMemo = { today, since: instantAt(addDays(today, -1), "00:00", STORE_TIME_ZONE), until: endOfDayIn(today, STORE_TIME_ZONE) };
  return windowMemo;
}

/**
 * The D1 reader (#1172), or undefined when the group is not whole in D1 yet (the caller reads R2). Throws when D1 or a
 * table fails. The rows are the R2 reader's: VISIBLE (group-messages.ts) is its privateKnowledge / JEV / audit-only
 * filter, and every cloud answer row is outcome "answer" (ingest.ts botEntry; an uncertain one is audit-only).
 */
export async function recentGroupD1(sql: SqlDb, input: RecentInput): Promise<RecentGroup | undefined> {
  const group = Number(input.groupId);
  if (!Number.isSafeInteger(group) || group <= 0) return undefined;
  const today = storeDayOf(new Date(input.now).toISOString());
  if (today === "invalid") return EMPTY;
  const state = await sql.prepare(RECENT_STATE_SQL).bind(String(group), `group:${group}`).first<{ complete: number | null; epoch: number }>();
  if (Number(state?.complete) !== 1) return undefined;
  const epoch = Number(state!.epoch);
  const { since, until } = storeWindow(today);
  const [users, answers] = await Promise.all([
    recentGroupMessages(sql, group, { since, until, limit: RECENT_GROUP_MESSAGES, epoch, role: "user" }),
    recentGroupMessages(sql, group, { since, until, limit: RECENT_ANSWERS, epoch, role: "bot" }),
  ]);
  return framed([...users].reverse(), [...answers].reverse(), input);
}

export interface RecentSources {
  sql?: SqlDb;
  bucket?: RawBucket;
  /** `group_recent_d1_failed` with the error name when the D1 read fails and R2 is read instead. Never ids or text. */
  log?: (event: string, data: Record<string, string | number>) => void;
}

/** #1172: D1 when the group is whole there; otherwise, or when D1 fails, the R2 reader. Neither: no background. */
export async function recentGroupFrom(sources: RecentSources, input: RecentInput): Promise<RecentGroup> {
  if (sources.sql) {
    try {
      const d1 = await recentGroupD1(sources.sql, input);
      if (d1) return d1;
    } catch (error) {
      sources.log?.("group_recent_d1_failed", { name: error instanceof Error && /^[A-Za-z0-9_-]{1,40}$/.test(error.name) ? error.name : "Error" });
    }
  }
  return sources.bucket ? recentGroup(sources.bucket, input) : EMPTY;
}
