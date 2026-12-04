/**
 * history_search for a cloud group (#922, #1154). With D1 and a group whose R2 backfill is complete
 * (group_messages_backfill.complete, messages-backfill.ts), the cloud rows come from group_messages: FTS5 trigram
 * MATCH ranked by bm25, 1–2 character terms by LIKE over the window's newest LIKE_ROWS rows. Before the group's first
 * cloud row the bot's own archive in R2 (`sessions/`) is still read, as before, unless the bot's pre-cloud logs have been
 * imported into group_messages (#1169, a complete importMarkerKey marker): then D1 holds those rows too. Without D1, without the tables, or
 * before the backfill is complete, the R2 path of #922 runs unchanged (history day objects, keyword-count scoring).
 *
 * Ranking: each source's relevance is scaled to 0..1 by its best hit, then multiplied by a time decay with half-life
 * HALF_LIFE_DAYS. With `since`/`until` (YYYY-MM-DD in the report zone) only that range is searched, ordered by
 * relevance, then recency. The range is clamped to the HISTORY_DAYS window (#888 has not set a longer retention).
 * Privacy: rows flagged private knowledge, audit-only or JEV are never returned, neither as hits nor as context lines.
 * No Node imports: the Worker bundles this file.
 */
import type { SqlDb } from "../db/sql.js";
import { tokenize } from "../corpus-tokens.js";
import { readBotArchiveRaw, readGroupHistoryRaw, type RawBucket } from "../dashboard/cloud-projection.js";
import { STORE_TIME_ZONE, storeDayOf } from "../dashboard/message-rules.js";
import { addDays, clockIn, dayIn, endOfDayIn, instantAt, weekdayOf } from "../report-calendar.js";
import { MESSAGE_FIELDS, VISIBLE, messageOf, type MessageRow } from "./group-messages.js";
import { IMPORT_SQL, importMarkerKey, parseImportMarker } from "../conversation/messages-import-sql.js";

/** Days of group rows history_search reads by default (#922): the session retention period. */
export const HISTORY_DAYS = 30;
/** Relevance halves every week of age when no range is given (#1154). */
export const HALF_LIFE_DAYS = 7;
export const MAX_HITS = 6;
/** FTS candidates by relevance and by recency, before the decay re-ranks them. */
const CANDIDATES = 100;
/** A short-term-only query reads at most this many of the window's newest rows (LIKE cannot use an index). */
export const LIKE_ROWS = 5000;
const SHORT_SLOTS = 4;
const PHRASES_MAX = 12;
const DAY_MS = 86_400_000;

export interface HistoryRow { t: string; role?: string; nick?: string; userId?: number | string; text?: string }
export interface HistoryQuery { query: string; since?: string; until?: string }
export interface HistoryDeps { sql?: SqlDb; bucket?: RawBucket; zone: string; now: number }

/**
 * Search terms: runs of CJK, and runs of other letters and digits. A term of 3+ characters is an FTS phrase (trigram
 * needs three); a CJK run longer than six is also split into its overlapping three-character pieces, so filler around
 * the keyword («上周说的那个向量数据库») does not stop a match and bm25 favours rows sharing more pieces. 1–2 character
 * terms («猫», «AI», «缓存») go to LIKE when nothing else is left, and otherwise only raise the rank of rows containing them.
 */
export function historyTerms(query: string): { phrases: string[]; short: string[] } {
  const q = query.toLowerCase().normalize("NFKC");
  const runs = q.match(/[㐀-䶿一-鿿豈-﫿]+|(?:[^\s\p{P}\p{S}㐀-䶿一-鿿豈-﫿]|[+#])+/gu) ?? [];
  const phrases: string[] = [], short: string[] = [];
  const add = (list: string[], term: string) => { if (!list.includes(term)) list.push(term); };
  for (const run of runs) {
    const chars = [...run].slice(0, 64);
    if (chars.length <= 2) { add(short, chars.join("")); continue; }
    add(phrases, chars.join(""));
    if (chars.length > 6 && /[㐀-鿿豈-﫿]/u.test(run)) for (let i = 0; i + 3 <= chars.length; i++) add(phrases, chars.slice(i, i + 3).join(""));
  }
  return { phrases: phrases.slice(0, PHRASES_MAX), short: short.slice(0, SHORT_SLOTS) };
}

/** A quoted FTS5 phrase per term, OR-ed. Quotes in a term are dropped, so query operators stay text. */
export const ftsQuery = (phrases: readonly string[]) => phrases.map(p => `"${p.replaceAll('"', "")}"`).join(" OR ");
const likePattern = (term: string) => `%${term.replace(/[\\%_]/g, c => `\\${c}`)}%`;

/**
 * byRank / byTime: the unary + keeps SQLite from probing group_messages_at for every FTS match (without ANALYZE it
 * prefers that range over the rowid); each match is one primary-key lookup (test/group-messages.ts checks the plan).
 */
export const SQL = {
  /** Whether D1 holds every cloud row of the group (the backfill reached the dual write). */
  complete: "SELECT CAST(json_extract(value, '$.complete') AS INTEGER) AS complete FROM kv_state WHERE namespace = 'group_messages_backfill' AND key = ?",
  /** The group's first cloud row: before it, the bot's archive is the record (#922). */
  first: "SELECT min(at) AS first FROM group_messages WHERE group_id = ?",
  byRank: `SELECT ${MESSAGE_FIELDS.split(", ").map(c => `m.${c}`).join(", ")}, bm25(group_messages_fts) AS rank
  FROM group_messages_fts JOIN group_messages m ON m.seq = group_messages_fts.rowid
  WHERE group_messages_fts MATCH ? AND +m.group_id = ? AND +m.at >= ? AND +m.at <= ? AND m.private_knowledge = 0 AND m.audit_only = 0 AND m.jev = 0
  ORDER BY rank LIMIT ${CANDIDATES}`,
  byTime: `SELECT ${MESSAGE_FIELDS.split(", ").map(c => `m.${c}`).join(", ")}, bm25(group_messages_fts) AS rank
  FROM group_messages_fts JOIN group_messages m ON m.seq = group_messages_fts.rowid
  WHERE group_messages_fts MATCH ? AND +m.group_id = ? AND +m.at >= ? AND +m.at <= ? AND m.private_knowledge = 0 AND m.audit_only = 0 AND m.jev = 0
  ORDER BY m.at DESC LIMIT ${CANDIDATES}`,
  /** Fixed text: SHORT_SLOTS patterns, unused slots repeat the first. Each pattern is ≤ 50 bytes (D1's LIKE limit). */
  like: `SELECT ${MESSAGE_FIELDS} FROM (SELECT ${MESSAGE_FIELDS} FROM group_messages
    WHERE group_id = ? AND at >= ? AND at <= ? AND ${VISIBLE} ORDER BY at DESC, seq DESC LIMIT ${LIKE_ROWS})
  WHERE ${Array(SHORT_SLOTS).fill("text LIKE ? ESCAPE '\\'").join(" OR ")} LIMIT ${CANDIDATES * 2}`,
  before: `SELECT ${MESSAGE_FIELDS} FROM group_messages WHERE group_id = ? AND at <= ? AND (at < ? OR seq < ?) AND ${VISIBLE} ORDER BY at DESC, seq DESC LIMIT 2`,
  after: `SELECT ${MESSAGE_FIELDS} FROM group_messages WHERE group_id = ? AND at >= ? AND (at > ? OR seq > ?) AND ${VISIBLE} ORDER BY at, seq LIMIT 2`,
} as const;

interface Hit { row: HistoryRow; rel: number; context: () => Promise<HistoryRow[]> }
interface Window { from: string; to: string; ranged: boolean; clamped: boolean; fromDay: string; toDay: string }

/** Thrown for parameters the tool rejects; the message is the tool's reply. */
export class HistoryParamError extends Error {}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (d: string) => DATE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

/** The searched instants. Default: the HISTORY_DAYS store days ending today plus the day before (windowDays). */
export function historyWindow(q: Pick<HistoryQuery, "since" | "until">, zone: string, now: number): Window {
  const today = storeDayOf(new Date(now).toISOString());
  const floor = instantAt(addDays(today, -HISTORY_DAYS), "00:00", STORE_TIME_ZONE);
  const nowIso = new Date(now).toISOString();
  if (q.since === undefined && q.until === undefined) return { from: floor, to: nowIso, ranged: false, clamped: false, fromDay: storeDayOf(floor), toDay: today };
  for (const d of [q.since, q.until]) if (d !== undefined && !validDate(d)) throw new HistoryParamError("时间范围无效：since / until 要写成 YYYY-MM-DD。");
  if (q.since && q.until && q.since > q.until) throw new HistoryParamError("时间范围无效：since 不能晚于 until。");
  const asked = q.since ? instantAt(q.since, "00:00", zone) : floor;
  const end = q.until ? endOfDayIn(q.until, zone) : nowIso;
  const from = asked < floor ? floor : asked, to = end > nowIso ? nowIso : end;
  if (from > to) throw new HistoryParamError(`时间范围不在可检索的最近 ${HISTORY_DAYS} 天内。`);
  return { from, to, ranged: true, clamped: asked < floor, fromDay: storeDayOf(from), toDay: storeDayOf(to) };
}

/** The #922 keyword count: query bigrams and latin words found in the row (the R2 path's scoring, unchanged). */
function countScore(terms: ReadonlySet<string>, text: string): number {
  return tokenize(text.slice(0, 400)).reduce((n, t) => n + (terms.has(t) ? 1 : 0), 0);
}

/** Hits from rows already in memory (R2): the keyword count, context from the neighbouring rows. */
function memoryHits(rows: readonly HistoryRow[], query: string, w: Window): Hit[] {
  const terms = new Set(tokenize(query));
  if (!terms.size) return [];
  return rows.flatMap((row, index) => {
    if (row.t < w.from || row.t > w.to) return [];
    const rel = countScore(terms, row.text ?? "");
    return rel > 0 ? [{ row, rel, context: async () => rows.slice(Math.max(0, index - 2), index + 3) }] : [];
  });
}

const rowOf = (r: MessageRow): HistoryRow => { const m = messageOf(r); return { t: m.t, role: m.role, nick: m.nick, userId: m.userId, text: m.text }; };

/** Hits from group_messages: FTS by relevance and by recency (or LIKE for short-only queries), context by index. */
async function d1Hits(sql: SqlDb, group: number, query: string, w: Window): Promise<Hit[]> {
  const { phrases, short } = historyTerms(query);
  const contains = (text: string) => short.filter(s => text.toLowerCase().includes(s)).length;
  const context = (r: MessageRow) => async () => {
    const [before, after] = await Promise.all([
      sql.prepare(SQL.before).bind(group, r.at, r.at, r.seq).all<MessageRow>(),
      sql.prepare(SQL.after).bind(group, r.at, r.at, r.seq).all<MessageRow>(),
    ]);
    return [...before.reverse(), r, ...after].map(rowOf);
  };
  if (phrases.length) {
    const match = ftsQuery(phrases);
    const seen = new Map<number, MessageRow & { rank: number }>();
    for (const statement of [SQL.byRank, SQL.byTime]) {
      for (const r of await sql.prepare(statement).bind(match, group, w.from, w.to).all<MessageRow & { rank: number }>()) seen.set(Number(r.seq), r);
    }
    // bm25 is negative, more negative is better. A short term found in the row adds half of it again per term.
    return [...seen.values()].map(r => ({ row: rowOf(r), rel: -Number(r.rank) * (1 + 0.5 * contains(r.text)), context: context(r) }))
      .filter(h => h.rel > 0);
  }
  if (!short.length) return [];
  const patterns = Array.from({ length: SHORT_SLOTS }, (_, i) => likePattern(short[i] ?? short[0]!));
  const rows = await sql.prepare(SQL.like).bind(group, w.from, w.to, ...patterns).all<MessageRow>();
  return rows.map(r => ({ row: rowOf(r), rel: contains(r.text), context: context(r) })).filter(h => h.rel > 0);
}

/** D1 path; undefined when the group is not fully in D1 yet (the caller reads R2). Throws when D1 or a table fails. */
async function d1History(sql: SqlDb, bucket: RawBucket | undefined, group: number, query: string, w: Window): Promise<Hit[][] | undefined> {
  const state = await sql.prepare(SQL.complete).bind(String(group)).first<{ complete: number }>();
  if (Number(state?.complete) !== 1) return undefined;
  const first = (await sql.prepare(SQL.first).bind(group).first<{ first: string | null }>())?.first ?? undefined;
  const cloud = await d1Hits(sql, group, query, w);
  if (!bucket || (first && first <= w.from)) return [cloud];
  // #1169: the pre-cloud logs are in D1 (first is then the oldest imported row). Read only here, where the archive would be.
  if (parseImportMarker((await sql.prepare(IMPORT_SQL.marker).bind(importMarkerKey(group)).first<{ value: string }>())?.value)?.complete) return [cloud];
  // Before the first cloud row the bot's archive is the record; from it on, the bot's later rows repeat the cloud's.
  // An import still running or cut off wrote newest first, so `first` is then its oldest row: no gap, nothing twice.
  const archive = (await readBotArchiveRaw(bucket, group, w.fromDay, first ? storeDayOf(first) : w.toDay)).filter(row => !first || row.t < first) as HistoryRow[];
  return [cloud, memoryHits(archive, query, w)];
}

/** #922's R2 path: the group's history day objects and parts, and the bot's archive before the first cloud row. */
async function r2History(bucket: RawBucket, group: number, query: string, w: Window): Promise<Hit[][]> {
  const cloud = await readGroupHistoryRaw(bucket, group, w.fromDay, w.toDay);
  const first = cloud[0]?.t;
  const before = (await readBotArchiveRaw(bucket, group, w.fromDay, first ? storeDayOf(first) : w.toDay)).filter(row => !first || row.t < first);
  return [memoryHits([...before, ...cloud] as HistoryRow[], query, w)];
}

/** Rank each source by its own best hit, decay by age unless a range was given, keep MAX_HITS. */
export function rankHits<T extends { row: HistoryRow; rel: number }>(sources: readonly (readonly T[])[], now: number, ranged: boolean): T[] {
  const scored = sources.flatMap(hits => {
    const best = Math.max(0, ...hits.map(h => h.rel));
    return best > 0 ? hits.map(h => ({ hit: h, rel: h.rel / best })) : [];
  }).map(({ hit, rel }) => {
    const age = Math.max(0, now - Date.parse(hit.row.t)) / DAY_MS;
    return { hit, score: ranged ? rel : rel * 0.5 ** (age / HALF_LIFE_DAYS) };
  });
  return scored.sort((a, b) => b.score - a.score || b.hit.row.t.localeCompare(a.hit.row.t)).slice(0, MAX_HITS).map(s => s.hit);
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const md = (day: string) => day.slice(5);

/** 「10-21 周二 14:03，3 天前」 in the report zone. */
export function hitTime(t: string, zone: string, now: number): string {
  const day = dayIn(t, zone), today = dayIn(now, zone);
  const ago = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY_MS);
  const rel = ago <= 0 ? "今天" : ago === 1 ? "昨天" : `${ago} 天前`;
  return `${md(day)} ${WEEKDAYS[weekdayOf(day)]} ${clockIn(t, zone)}，${rel}`;
}

const who = (row: HistoryRow) => row.role === "bot" ? "bot" : `${row.nick ?? ""}(${row.userId})`;

export const NO_HITS = "（群聊历史里没有搜到相关内容）";
export const UNAVAILABLE = "（群聊历史暂时读不到，稍后再试）";

/** The tool's reply. Never throws except HistoryParamError. */
export async function searchGroupHistory(groupId: string, q: HistoryQuery, deps: HistoryDeps): Promise<string> {
  const w = historyWindow(q, deps.zone, deps.now);
  const group = Number(groupId);
  let sources: Hit[][] | undefined;
  if (deps.sql) {
    try { sources = await d1History(deps.sql, deps.bucket, group, q.query, w); } catch { sources = undefined; }
  }
  try {
    if (!sources) {
      if (!deps.bucket) return UNAVAILABLE;
      sources = await r2History(deps.bucket, group, q.query, w);
    }
  } catch {
    return UNAVAILABLE;
  }
  const hits = rankHits(sources, deps.now, w.ranged);
  if (!hits.length) return w.clamped ? `${NO_HITS}（只能检索最近 ${HISTORY_DAYS} 天）` : NO_HITS;
  const clock = (t: string) => `${md(dayIn(t, deps.zone))} ${clockIn(t, deps.zone)}`;
  const blocks: string[] = [];
  for (const hit of hits) {
    let around: HistoryRow[] = [];
    try { around = await hit.context(); } catch { around = []; }
    const body = (hit.row.text ?? "").slice(0, 400);
    const ctx = around.length > 1 ? `\n  当时上下文：\n  ${around.map(r => `[${clock(r.t)}] ${who(r)}: ${(r.text ?? "").slice(0, 200)}`).join("\n  ")}` : "";
    blocks.push(`【${hitTime(hit.row.t, deps.zone, deps.now)}】${who(hit.row)}: ${body}${ctx}`);
  }
  const range = `${md(dayIn(w.from, deps.zone))} 至 ${md(dayIn(w.to, deps.zone))}`;
  const head = w.ranged
    ? `（检索范围 ${range}${w.clamped ? `，更早的超出最近 ${HISTORY_DAYS} 天、没有检索` : ""}；按相关度排序）`
    : `（检索范围 ${range}；按相关度排序，越近的越靠前）`;
  return `${head}\n\n${blocks.join("\n\n")}`;
}
