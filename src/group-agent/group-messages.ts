/**
 * #1154 step 1: cloud group messages in D1 (0050 group_messages, FTS5 trigram group_messages_fts), next to the R2
 * segments that are still the record. /ingest and delivered answers write here after the R2 put (ingest.ts); the daily
 * backfill copies the R2 rows written before that (messages-backfill.ts). Same rows, same message id as
 * dashboard_messages (messageIdAsync), so every write is idempotent. Raw text, QQ ids and nicknames: never public,
 * never logged. Readers: history_search (history-search.ts) and the recent group chat (recent-chat.ts, #1172).
 * No Node imports: the Worker bundles this file.
 */
import type { SqlDb, SqlStatement, SqlValue } from "../db/sql.js";
import { jevDerived } from "../jev-boundary.js";
import { auditOnlyRow, messageIdAsync, storeDayOf } from "../dashboard/message-rules.js";
import { MESSAGE_ID } from "./message-images.js";
import { addDays } from "../report-calendar.js";
import type { SessionEntry } from "../session-types.js";

/** The fields of a SessionEntry (src/session-log.ts) a group row carries; R2 rows and CloudSessionEntry both fit. */
export interface GroupRowInput {
  t: string;
  kind?: string;
  role: "user" | "bot";
  groupId?: number | string;
  userId: number | string;
  nick?: string;
  text: string;
  turnId?: string;
  commitTurn?: string;
  privateKnowledge?: boolean;
  experiment?: unknown;
  delivery?: unknown;
  body?: unknown;
}

/** What the R2 row does not keep: the quoted message ids and the image count of the QQ message (ingest only). */
export interface MessageMeta { replyTo?: readonly string[]; images?: number }

/** 0050's CHECK. Longer text (a 200k-character paste) is cut and flagged; R2 keeps the whole row. */
export const D1_TEXT_MAX = 20_000;
/** entriesFromEvent's image row (ingest.ts IMAGE_PLACEHOLDER). */
const IMAGE_ROW = "[发送了一张图片]";
const POSITIVE = /^[1-9][0-9]{0,18}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const COLUMNS = "group_id, id, at, day, role, user_id, nick, text, truncated, turn_id, reply_to, images, private_knowledge, audit_only, jev, epoch, source, ingested_at";
/** Live rows: the group's epoch now (missing row = 0, as session-store.ts and message-images.ts read it). */
export const INSERT_INGESTED = `INSERT INTO group_messages (${COLUMNS})
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, coalesce((SELECT CAST(value AS INTEGER) FROM kv_state WHERE namespace = 'conversation_epochs' AND key = ?), 0), 'ingest', ?)
  ON CONFLICT(group_id, id) DO NOTHING`;
/** Backfilled rows: the epoch at write time is not known. A row /ingest already wrote stays as it is. */
export const INSERT_BACKFILLED = `INSERT INTO group_messages (${COLUMNS})
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'backfill', ?)
  ON CONFLICT(group_id, id) DO NOTHING`;

/** Statements per D1 batch, like the review job's (cloud-projection.ts BATCH_STATEMENTS). */
export const WRITE_BATCH = 50;

const flag = (value: boolean) => value ? 1 : 0;
const idText = (value: unknown) => {
  const s = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : "";
  return POSITIVE.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : undefined;
};

/** Reply segment ids and image segments of a QQ group event (connector/lib/group-turn.js reads the same segments). */
export function messageMeta(event: unknown): MessageMeta {
  const parts: unknown[] = Array.isArray((event as { message?: unknown })?.message) ? (event as { message: unknown[] }).message : [];
  const replyTo: string[] = [];
  let images = 0;
  for (const part of parts) {
    const seg = part as { type?: unknown; data?: { id?: unknown } } | null;
    if (seg?.type === "image") images++;
    if (seg?.type !== "reply") continue;
    const id = typeof seg.data?.id === "number" && Number.isSafeInteger(seg.data.id) ? String(seg.data.id) : seg.data?.id;
    if (typeof id === "string" && MESSAGE_ID.test(id) && !replyTo.includes(id) && replyTo.length < 4) replyTo.push(id);
  }
  return { ...(replyTo.length ? { replyTo } : {}), ...(images ? { images } : {}) };
}

/**
 * The bound values of one row (without the epoch's chat key), or undefined for a row 0050 cannot hold: not a group
 * row of `group`, a bad time or id, empty text. Flags are the R2 readers' predicates (cloud-projection.ts readRaw).
 */
export async function rowValues(row: GroupRowInput, group: number, meta: MessageMeta, now: string): Promise<SqlValue[] | undefined> {
  if ((row.kind !== undefined && row.kind !== "group") || idText(row.groupId) !== group) return undefined;
  const userId = idText(row.userId), time = Date.parse(row.t);
  if (!userId || !Number.isFinite(time) || typeof row.text !== "string" || !row.text || (row.role !== "user" && row.role !== "bot")) return undefined;
  const at = new Date(time).toISOString(), day = storeDayOf(at);
  if (at.length !== 24 || !DAY.test(day)) return undefined;
  // The fields as the row holds them: the id must equal dashboard_messages.id and readObject's rawIdOf.
  const id = await messageIdAsync(row as Parameters<typeof messageIdAsync>[0]);
  const chars = [...row.text];
  const text = chars.length > D1_TEXT_MAX ? chars.slice(0, D1_TEXT_MAX).join("") : row.text;
  const turn = row.turnId ?? row.commitTurn;
  const turnId = typeof turn === "string" && turn.length >= 1 && turn.length <= 150 ? turn : null;
  const replies = row.role === "bot" ? (turnId ? [turnId] : []) : [...(meta.replyTo ?? [])];
  const images = row.role === "user" && row.text === IMAGE_ROW ? Math.max(1, Math.floor(meta.images ?? 1)) : 0;
  const nick = typeof row.nick === "string" ? [...row.nick].slice(0, 200).join("") : null;
  return [
    group, id, at, day, row.role, userId, nick, text, flag(chars.length > D1_TEXT_MAX), turnId,
    replies.length ? JSON.stringify(replies).slice(0, 200) : null, images,
    flag(!!row.privateKnowledge), flag(auditOnlyRow(row)), flag(jevDerived(row)), now,
  ];
}

/** Statements for `rows` of one group: INSERT_INGESTED (with the epoch key) or INSERT_BACKFILLED. Unusable rows are skipped. */
export async function rowStatements(sql: SqlDb, rows: readonly GroupRowInput[], group: number, opts: { source: "ingest" | "backfill"; now: string; meta?: MessageMeta }): Promise<SqlStatement[]> {
  const out: SqlStatement[] = [];
  for (const row of rows) {
    const values = await rowValues(row, group, row.role === "user" ? opts.meta ?? {} : {}, opts.now);
    if (!values) continue;
    if (opts.source === "ingest") {
      const now = values.pop()!;
      out.push(sql.prepare(INSERT_INGESTED).bind(...values, `group:${group}`, now));
    } else {
      out.push(sql.prepare(INSERT_BACKFILLED).bind(...values));
    }
  }
  return out;
}

/**
 * Writes in WRITE_BATCH chunks; each chunk is all or nothing. Returns the rows actually inserted: one per statement
 * whose changes is not 0. D1 counts the FTS trigger's shadow-table writes in `changes` (seen under wrangler's local
 * runtime, 2026-10-24), so the number itself is not a row count.
 */
export async function writeStatements(sql: SqlDb, statements: readonly SqlStatement[]): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < statements.length; i += WRITE_BATCH) {
    for (const { changes } of await sql.batch(statements.slice(i, i + WRITE_BATCH))) if (changes > 0) inserted++;
  }
  return inserted;
}

/** One stored row as a reader gets it: SessionEntry field names (kind is always "group"), plus the D1 metadata. */
export interface GroupMessage {
  seq: number;
  id: string;
  t: string;
  day: string;
  kind: "group";
  role: "user" | "bot";
  groupId: number;
  userId: number;
  nick?: string;
  text: string;
  turnId?: string;
  replyTo: string[];
  images: number;
  /** NULL on backfilled rows: the epoch at write time is unknown. */
  epoch: number | null;
}

export interface MessageRow {
  seq: number; id: string; at: string; day: string; role: string; group_id: number; user_id: number; nick: string | null; text: string;
  turn_id: string | null; reply_to: string | null; images: number; epoch: number | null;
}
export const MESSAGE_FIELDS = "seq, id, at, day, role, group_id, user_id, nick, text, turn_id, reply_to, images, epoch";
/** Rows a reader may see: the same exclusions as every R2 reader (privateKnowledge, auditOnlyRow, jevDerived). */
export const VISIBLE = "private_knowledge = 0 AND audit_only = 0 AND jev = 0";

export function messageOf(row: MessageRow): GroupMessage {
  let replyTo: string[] = [];
  try { const parsed = row.reply_to ? JSON.parse(row.reply_to) : []; if (Array.isArray(parsed)) replyTo = parsed.filter((x): x is string => typeof x === "string"); } catch { /* a bad cell is no reply */ }
  return {
    seq: Number(row.seq), id: String(row.id), t: String(row.at), day: String(row.day), kind: "group", role: row.role === "bot" ? "bot" : "user",
    groupId: Number(row.group_id), userId: Number(row.user_id), ...(row.nick !== null ? { nick: String(row.nick) } : {}), text: String(row.text),
    ...(row.turn_id !== null ? { turnId: String(row.turn_id) } : {}), replyTo, images: Number(row.images), epoch: row.epoch === null ? null : Number(row.epoch),
  };
}

export const RECENT_MAX = 200;
const RECENT_SQL = `SELECT ${MESSAGE_FIELDS} FROM group_messages
  WHERE group_id = ? AND at >= ? AND at <= ? AND ${VISIBLE} AND (? IS NULL OR role = ?) AND (? IS NULL OR coalesce(epoch, 0) = ?)
  ORDER BY at DESC, seq DESC LIMIT ?`;

/**
 * The newest `limit` visible rows of one group (oldest first), newest by row time then by insert order.
 * `since`/`until`: UTC ISO bounds (inclusive). `epoch`: only rows of that conversation epoch (#1172). A backfilled row
 * (epoch NULL, unknown) counts as epoch 0: it is kept while the group has never been reset and left out after any
 * reset, because nothing records when that reset was, so a reset is never undone by old rows.
 */
export async function recentGroupMessages(sql: SqlDb, groupId: number | string, opts: { since: string; until?: string; limit?: number; epoch?: number; role?: "user" | "bot" }): Promise<GroupMessage[]> {
  const group = idText(groupId);
  if (!group) return [];
  const limit = Math.max(1, Math.min(RECENT_MAX, Math.floor(opts.limit ?? 8)));
  const epoch = Number.isSafeInteger(opts.epoch) ? opts.epoch! : null;
  const role = opts.role ?? null;
  const rows = await sql.prepare(RECENT_SQL).bind(group, opts.since, opts.until ?? "9999", role, role, epoch, epoch, limit).all<MessageRow>();
  return rows.map(messageOf).reverse();
}

// ---------------------------------------------------------------- store days of raw rows (#1172 第 2 步)

/**
 * #1172 第 2 步: the R2 readers of whole store days (the cloud review and the reports' coverage in
 * src/dashboard/cloud-projection.ts, "我的问答" in src/accounts/cloud-workspace.ts, the daily rollup in daily-stats-job.ts)
 * read these instead when every group they read is whole in D1: group_messages_backfill.complete, the condition
 * history_search and the recent chat use. Rows come back as the SessionEntry the R2 segment held, so the readers'
 * code after the read is unchanged.
 */
export const COMPLETE_SQL = (n: number) =>
  `SELECT count(*) AS n FROM kv_state WHERE namespace = 'group_messages_backfill' AND key IN (${Array(n).fill("?").join(", ")}) AND CAST(json_extract(value, '$.complete') AS INTEGER) = 1`;

/** Whether every group of `groups` is whole in D1. Throws when D1 or the table fails (the caller reads R2). */
export async function groupsComplete(sql: SqlDb, groups: readonly number[]): Promise<boolean> {
  const unique = [...new Set(groups)];
  if (!unique.length || unique.some(g => !Number.isSafeInteger(g) || g <= 0)) return false;
  const row = await sql.prepare(COMPLETE_SQL(unique.length)).bind(...unique.map(String)).first<{ n: number }>();
  return Number(row?.n) === unique.length;
}

/**
 * The UTC range that holds every instant of store days fromDay..toDay (Australia/Melbourne is UTC+10 or +11), for the
 * (group_id, at) index; `day` (storeDayOf(at), the R2 key day) then keeps exactly those days.
 */
export const dayRange = (fromDay: string, toDay: string): [string, string, string, string] =>
  [`${addDays(fromDay, -1)}T00:00:00.000Z`, `${addDays(toDay, 1)}T00:00:00.000Z`, fromDay, toDay];
const DAYS_WHERE = "group_id = ? AND at >= ? AND at < ? AND day >= ? AND day <= ?";
const VISIBLE_OF = "(private_knowledge = 0 AND audit_only = 0 AND jev = 0)";

/**
 * What changes when a row of these days is added: the count and the newest seq of every row (flagged ones too, as the R2
 * readers' fingerprints list every object), and whether a visible row was cut at D1_TEXT_MAX. Rows are only ever added
 * (#1154: nothing deletes or rewrites them before #888), so (n, last) names the set.
 */
export const DAYS_STAMP_SQL = `SELECT count(*) AS n, coalesce(max(seq), 0) AS last, coalesce(max(truncated * ${VISIBLE_OF}), 0) AS cut
  FROM group_messages WHERE ${DAYS_WHERE}`;
/** The same per store day, for the daily rollup's per-day signatures. */
export const DAY_STAMPS_SQL = `SELECT day, count(*) AS n, max(seq) AS last FROM group_messages WHERE ${DAYS_WHERE} GROUP BY day`;
/** The rows themselves, in row time then insert order. `?` 1/0: visible rows only, or every row (the workspace's). */
export const DAYS_ROWS_SQL = `SELECT seq, id, at, role, user_id, nick, text, truncated, turn_id, private_knowledge, audit_only, jev
  FROM group_messages WHERE ${DAYS_WHERE} AND (? = 0 OR ${VISIBLE_OF}) ORDER BY at, seq`;

export interface DaysStamp { n: number; last: number; cut: boolean }

export async function daysStamp(sql: SqlDb, group: number, fromDay: string, toDay: string): Promise<DaysStamp> {
  const row = await sql.prepare(DAYS_STAMP_SQL).bind(group, ...dayRange(fromDay, toDay)).first<{ n: number; last: number; cut: number }>();
  return { n: Number(row?.n ?? 0), last: Number(row?.last ?? 0), cut: Number(row?.cut ?? 0) === 1 };
}

/** n:last per store day of fromDay..toDay that has rows. */
export async function dayStamps(sql: SqlDb, group: number, fromDay: string, toDay: string): Promise<Map<string, string>> {
  const rows = await sql.prepare(DAY_STAMPS_SQL).bind(group, ...dayRange(fromDay, toDay)).all<{ day: string; n: number; last: number }>();
  return new Map(rows.map(r => [String(r.day), `${Number(r.n)}:${Number(r.last)}`]));
}

interface DaysRow {
  seq: number; id: string; at: string; role: string; user_id: number; nick: string | null; text: string; truncated: number; turn_id: string | null;
  private_knowledge: number; audit_only: number; jev: number;
}

/** A stored row with its message id (dashboard_messages.id, the R2 readers' rawIdOf). */
export interface StoredEntry { id: string; entry: SessionEntry }

/**
 * The row as the R2 segment holds it, in the fields the readers look at: ingest.ts entriesFromEvent (user rows) and
 * botEntry (answers: outcome "answer"; an uncertain one carries its turn in commitTurn). The flags come back as the
 * fields the R2 predicates read, so privateKnowledge, auditOnlyRow and jevDerived give the same answer.
 */
function entryOf(r: DaysRow, group: number): SessionEntry {
  const bot = r.role === "bot", audit = bot && Number(r.audit_only) === 1;
  const turn = r.turn_id === null ? {} : audit ? { commitTurn: String(r.turn_id) } : { turnId: String(r.turn_id) };
  return {
    t: String(r.at), kind: "group", role: bot ? "bot" : "user", groupId: group, userId: Number(r.user_id), ...(r.nick !== null ? { nick: String(r.nick) } : {}),
    text: String(r.text), ...turn, ...(bot ? { outcome: "answer" as const } : {}), ...(audit ? { delivery: "uncertain" as const } : {}),
    ...(Number(r.private_knowledge) === 1 ? { privateKnowledge: true } : {}), ...(Number(r.jev) === 1 ? { experiment: "jev-v1" as const } : {}),
  };
}

/**
 * One group's rows of store days fromDay..toDay, oldest first (row time, then insert order: a message's text row before
 * its image row, as in the segment). `flagged`: also the private-knowledge, audit-only and JEV rows (the workspace reads
 * every row, as it reads every segment line). Undefined when a row it would return was cut at D1_TEXT_MAX: the reader
 * then reads R2, which keeps the whole text, so its output stays the same.
 */
export async function daysRows(sql: SqlDb, group: number, fromDay: string, toDay: string, opts: { flagged?: boolean } = {}): Promise<StoredEntry[] | undefined> {
  const rows = await sql.prepare(DAYS_ROWS_SQL).bind(group, ...dayRange(fromDay, toDay), opts.flagged ? 0 : 1).all<DaysRow>();
  if (rows.some(r => Number(r.truncated) === 1)) return undefined;
  return rows.map(r => ({ id: String(r.id), entry: entryOf(r, group) }));
}
