/**
 * #1333: the link digest store on D1 (gateway/migrations/0075). One row per normalized address holds the fetched text and
 * the digest the model wrote, kept 30 days; one row per ask records who read it again, without account or group number
 * on anything a page prints. Group Worker and site Worker use the same functions. No Node imports.
 */
import type { SqlDb } from "../db/sql.js";
import { incrementCounter, purgeExpiredCounters } from "../db/rate-counters.js";
import { LINK_DIGEST_KEY, digestKey, isDigestListingUrl, normalizeLinkUrl } from "./normalize.js";

/** Decision (#1333): the stored text of an article is kept 30 days, then the next ask fetches the page again. Listings are not stored (#1788). */
export const LINK_DIGEST_TTL_MS = 30 * 86_400_000;
const BODY_MAX = 30_000;
const SUMMARY_MAX = 600;
const POINT_MAX = 160;
const POINTS_MAX = 8;
const TITLE_MAX = 200;
const QUESTION_MAX = 120;
const QUESTIONS_SHOWN = 8;
/** How many of a group's newest digests one search looks through. */
export const SEARCH_WINDOW = 200;

export interface LinkDigest {
  key: string;
  /** The group this row belongs to. Used to decide who may read the questions; never printed. */
  groupId: string;
  url: string;
  host: string;
  title: string;
  body: string;
  summary: string;
  points: string[];
  fetchedAt: number;
  expiresAt: number;
  firstFetchedAt: number;
}

interface Row { key: string; group_id: string; url: string; host: string; title: string; body: string; summary: string; points: string; first_fetched_at: number; fetched_at: number; expires_at: number }

function fromRow(row: Row): LinkDigest {
  let points: string[] = [];
  try { const parsed = JSON.parse(row.points); if (Array.isArray(parsed)) points = parsed.filter((p): p is string => typeof p === "string"); } catch { /* an unreadable list is an empty one */ }
  return { key: row.key, groupId: row.group_id, url: row.url, host: row.host, title: row.title, body: row.body, summary: row.summary, points, fetchedAt: row.fetched_at, expiresAt: row.expires_at, firstFetchedAt: row.first_fetched_at };
}

/** What a redacted credential becomes: the whole token goes, nothing of it stays. */
export const REDACTED = "〔已打码〕";
const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*-----[\s\S]*?(?:-----END [A-Z ]*-----|$)/g,
  /\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g,
  /\b(?:sk|pk|rk)-[\w-]{8,}/g,
  /\b(?:gh[pousr]|github_pat)_\w{10,}/g,
  /\bxox[abprs]-[\w-]{8,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{12,}/g,
  /\bBearer\s+\S+/gi,
  /\b(?:api[_-]?key|access[_-]?key|secret|token|password|passwd|pwd|authorization)\s*[:=：]\s*["']?[^\s"']+["']?/gi,
  // A long opaque run with both letters and digits (a key, a hash, a base64 blob) is a credential whatever it is called.
  /(?=[\w+=-]*\d)(?=[\w+=-]*[A-Za-z])[\w+=-]{24,}/g,
];


/**
 * One @mention. A nickname has no end marker, so the name is the whole run up to punctuation, a newline or a link (any length, no
 * cap that could leave its tail behind); a bracketed alias right after it (`名字(别名)`) goes with it. A nickname may also hold spaces
 * ("@小 明 同学 帮我读"), so up to two short following words of the same kind (non-ASCII after a non-ASCII name, an ASCII word after an
 * ASCII one) go too: it over-cuts the question on purpose, a leaked nickname is worse. A name of another kind stops it, so
 * "@dataclass 入门" keeps 入门. Numbers are removed before this runs so a long number is not cut from the middle.
 */
const NAME_STOP = "\\s，,。.！!？?；;、:：()（）\\[\\]【】<>@＠";
const NAME_RUN = `(?:(?!https?:)(?:\\.(?=[\\p{L}\\p{N}_])|[^${NAME_STOP}]))+`;
const MENTION_NAME = new RegExp(`^[@＠](${NAME_RUN})`, "u");
const MENTION_ALIAS = /^\s?[(（][^()（）\n]{0,40}[)）]/;
const MENTION_WORD = new RegExp(`^[ \\t]+(${NAME_RUN})`, "u");
const isAscii = (value: string) => /^[\x00-\x7f]+$/.test(value);
function stripMentions(text: string): string {
  let out = "", i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    const head = ch === "@" || ch === "＠" ? MENTION_NAME.exec(text.slice(i, i + 400)) : null;
    if (!head) { out += ch; i++; continue; }
    let end = i + head[0].length;
    const ascii = isAscii(head[1]!);
    for (let words = 0; ; ) {
      const alias = MENTION_ALIAS.exec(text.slice(end, end + 60));
      if (alias) { end += alias[0].length; continue; }
      const next = MENTION_WORD.exec(text.slice(end, end + 80));
      if (!next || isAscii(next[1]!) !== ascii || (ascii ? next[1]!.length > 12 : [...next[1]!].length > 3)) break;
      // A capitalised ASCII word is one more word of a display name ("@Alice Bob Carol Dave"): no count, so no tail is left.
      // Lowercase words (the start of the question) still stop after two.
      const namePart = ascii && /^\p{Lu}/u.test(next[1]!);
      if (!namePart && words >= 2) break;
      end += next[0].length; if (!namePart) words++;
    }
    out += " ";
    i = end;
  }
  return out;
}

/**
 * Text that goes on a page other members read: credentials replaced whole (never cut into pieces), no mention, no CQ code,
 * no e-mail address, no run of five or more digits even when dashes split it (a QQ, group or phone number); one line, cut to `max`.
 * Credentials go first, so no later step can leave a readable fragment of one.
 */
export function publicSnippet(value: string, max: number): string {
  let text = value;
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, ` ${REDACTED} `);
  return stripMentions(text
    .replace(/\[CQ:[^\]]*\]/g, " ")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, " ")
    .replace(/\p{Nd}(?:[-‐-―−]?\p{Nd}){4,}/gu, " "))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export class LinkDigestStore {
  constructor(private readonly sql: SqlDb, private readonly now: () => number = Date.now) {}

  /**
   * The stored digest of this link in this group while it is fresh; undefined when there is none, it expired, or the link cannot be cached.
   * A listing (home, /blog, /notes, a page, a tag) is never a hit, even when an unexpired row is already stored (#1788).
   */
  async fresh(groupId: string, rawUrl: string): Promise<LinkDigest | undefined> {
    const normalized = normalizeLinkUrl(rawUrl);
    if (!normalized || isDigestListingUrl(normalized)) return undefined;
    const row = await this.sql.prepare("SELECT * FROM link_digests WHERE key = ?").bind(await digestKey(groupId, normalized)).first<Row>();
    return row && row.expires_at > this.now() ? fromRow(row) : undefined;
  }

  /**
   * Store a page that was just fetched for this group. A second fetch of an expired row keeps its asks but drops the old summary
   * and points: they described the old text and the model files new ones.
   */
  async save(groupId: string, rawUrl: string, page: { title: string; text: string }): Promise<LinkDigest | undefined> {
    const normalized = normalizeLinkUrl(rawUrl);
    // Listings are not written back on the 30-day clock: an old row stays as it is until it expires on its own (#1788).
    if (!normalized || !page.text || isDigestListingUrl(normalized)) return undefined;
    const key = await digestKey(groupId, normalized), now = this.now();
    await this.sql.prepare(
      `INSERT INTO link_digests (key, group_id, url, host, title, body, first_fetched_at, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET title = excluded.title, body = excluded.body, summary = '', points = '[]', fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`,
    ).bind(key, groupId, normalized, new URL(normalized).hostname, publicSnippet(page.title, TITLE_MAX), page.text.slice(0, BODY_MAX), now, now, now + LINK_DIGEST_TTL_MS).run();
    return this.get(key);
  }

  async get(key: string): Promise<LinkDigest | undefined> {
    if (!LINK_DIGEST_KEY.test(key)) return undefined;
    const row = await this.sql.prepare("SELECT * FROM link_digests WHERE key = ?").bind(key).first<Row>();
    return row ? fromRow(row) : undefined;
  }

  /** The model's digest of a link it read this turn: one paragraph and a few points. Only for a link that is stored. */
  async saveDigest(groupId: string, rawUrl: string, summary: string, points: readonly string[]): Promise<boolean> {
    const normalized = normalizeLinkUrl(rawUrl);
    if (!normalized || isDigestListingUrl(normalized)) return false;
    const cleanSummary = publicSnippet(summary, SUMMARY_MAX);
    const cleanPoints = points.map(p => publicSnippet(p, POINT_MAX)).filter(Boolean).slice(0, POINTS_MAX);
    if (!cleanSummary) return false;
    const done = await this.sql.prepare("UPDATE link_digests SET summary = ?, points = ? WHERE key = ?").bind(cleanSummary, JSON.stringify(cleanPoints), await digestKey(groupId, normalized)).run();
    return done.changes === 1;
  }

  /**
   * A refetch of an expired link failed (or came back empty or blocked): clear the old text, summary and points instead of
   * keeping them for ever. The row, its asks and its expiry stay, so the page stays gone and the next ask fetches again.
   * A row that is still fresh is left alone.
   */
  async dropStale(groupId: string, rawUrl: string): Promise<boolean> {
    const normalized = normalizeLinkUrl(rawUrl);
    if (!normalized) return false;
    const done = await this.sql.prepare("UPDATE link_digests SET body = '', summary = '', points = '[]' WHERE key = ? AND expires_at <= ?")
      .bind(await digestKey(groupId, normalized), this.now()).run();
    return done.changes === 1;
  }

  /** One ask. `hit` is true when the stored text answered it and no page was fetched. */
  async recordAsk(key: string, groupId: string, question: string, hit: boolean, zoneDay: string): Promise<void> {
    await this.sql.prepare("INSERT INTO link_digest_asks (key, group_id, day, asked_at, hit, question) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(key, groupId, zoneDay, this.now(), hit ? 1 : 0, publicSnippet(question, QUESTION_MAX)).run();
  }

  /** Questions members asked about this link, newest first, as they may be shown: cleaned, without repeats. */
  async questions(key: string): Promise<string[]> {
    const rows = await this.sql.prepare("SELECT question FROM link_digest_asks WHERE key = ? AND question <> '' ORDER BY asked_at DESC LIMIT 40").bind(key).all<{ question: string }>();
    return [...new Set(rows.map(r => r.question))].slice(0, QUESTIONS_SHOWN);
  }

  async askCount(key: string): Promise<number> {
    return (await this.sql.prepare("SELECT COUNT(*) AS n FROM link_digest_asks WHERE key = ?").bind(key).first<{ n: number }>())?.n ?? 0;
  }

  async recordView(key: string, zoneDay: string): Promise<void> {
    await incrementCounter(this.sql, {
      namespace: "link_digest_views",
      subject: key,
      window: zoneDay,
      expiresAt: 0,
    });
  }

  /**
   * Groups that have a live digest and in which this QQ number has spoken, newest digest first (#1566). The membership test runs
   * inside the query, per group with a digest, on group_messages_user (0079), so a reader's own group is found however many other
   * groups updated since: the old "newest 20 groups, then filter" missed it once the whole site had more than 20.
   */
  async groupsForReader(qqId: number, limit = 20): Promise<string[]> {
    // #1769: unary `+` stops SQLite from choosing a full scan of link_digests_group for GROUP BY, so it range-scans link_digests_expires (expires_at > ?).
    const rows = await this.sql.prepare(
      `SELECT d.group_id AS group_id FROM (SELECT group_id, MAX(fetched_at) AS at FROM link_digests WHERE expires_at > ? GROUP BY +group_id) d
       WHERE EXISTS (SELECT 1 FROM group_messages m WHERE m.group_id = CAST(d.group_id AS INTEGER) AND m.user_id = ? AND m.role = 'user')
       ORDER BY d.at DESC LIMIT ?`,
    ).bind(this.now(), qqId, Math.min(Math.max(limit, 1), 50)).all<{ group_id: string }>();
    return rows.map(r => r.group_id);
  }

  /**
   * Count one search by this account in the current minute and say whether it is allowed (#1566). The count is a D1 row, so every
   * isolate shares it (the in-memory brake in the route only covers one). Rows of earlier minutes are deleted on an account's first hit.
   */
  async allowSearch(userId: string, max: number): Promise<boolean> {
    const now = this.now();
    const minute = Math.floor(now / 60_000);
    // One statement returns this caller's own count: add-then-read let concurrent searches all read the final total and all get 429.
    const row = await incrementCounter(this.sql, {
      namespace: "link_digest_search",
      subject: userId,
      window: String(minute),
      expiresAt: (minute + 1) * 60_000,
    });
    if (row.count === 1) await purgeExpiredCounters(this.sql, minute * 60_000 + 1);
    return row.count <= max;
  }

  /**
   * Digests (not expired) of the given groups matching a search word in title or summary, newest first. The address is not
   * matched: a word that hit it would tell a reader which links a group read. Only the newest SEARCH_WINDOW rows of each group
   * are looked at (index link_digests_group), so a search never scans the table. Empty query lists the newest.
   */
  async search(groupIds: readonly string[], query: string, limit = 20): Promise<LinkDigest[]> {
    if (!groupIds.length) return [];
    const q = query.trim().slice(0, 80).replace(/[\\%_]/g, c => `\\${c}`);
    const out: LinkDigest[] = [];
    for (const groupId of groupIds.slice(0, 10)) {
      const rows = await this.sql.prepare(
        `SELECT * FROM (SELECT * FROM link_digests WHERE group_id = ? ORDER BY fetched_at DESC LIMIT ${SEARCH_WINDOW}) WHERE expires_at > ? AND (? = '' OR title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\') ORDER BY fetched_at DESC LIMIT ?`,
      ).bind(groupId, this.now(), q, `%${q}%`, `%${q}%`, Math.min(Math.max(limit, 1), 50)).all<Row>();
      out.push(...rows.map(fromRow));
    }
    return out.sort((a, b) => b.fetchedAt - a.fetchedAt).slice(0, Math.min(Math.max(limit, 1), 50));
  }

  /** The links asked about most on one report day in one group, for the daily report's「今天大家在读」line. */
  async topForDay(groupId: string, day: string, limit = 3): Promise<{ key: string; title: string; url: string; asks: number }[]> {
    const rows = await this.sql.prepare(
      `SELECT d.key AS key, d.title AS title, d.url AS url, COUNT(*) AS asks FROM link_digest_asks a JOIN link_digests d ON d.key = a.key AND d.group_id = a.group_id
       WHERE a.group_id = ? AND a.day = ? GROUP BY d.key ORDER BY asks DESC, MAX(a.asked_at) DESC LIMIT ?`,
    ).bind(groupId, day, limit).all<{ key: string; title: string; url: string; asks: number }>();
    return rows;
  }

  /** The numbers #1333 asks to be able to count, for the days [from, to] on the report calendar. */
  async stats(from: string, to: string): Promise<{ asks: number; fetches: number; cacheHits: number; newPages: number; views: number }> {
    const asks = await this.sql.prepare("SELECT COUNT(*) AS asks, COALESCE(SUM(hit), 0) AS hits FROM link_digest_asks WHERE day >= ? AND day <= ?").bind(from, to).first<{ asks: number; hits: number }>();
    const newPages = await this.sql.prepare(
      "SELECT COUNT(*) AS n FROM link_digests d WHERE (SELECT MIN(day) FROM link_digest_asks a WHERE a.key = d.key) BETWEEN ? AND ?",
    ).bind(from, to).first<{ n: number }>();
    const views = await this.sql
      .prepare("SELECT COALESCE(SUM(count), 0) AS n FROM rate_counters WHERE namespace = 'link_digest_views' AND window >= ? AND window <= ?")
      .bind(from, to)
      .first<{ n: number }>();
    const total = asks?.asks ?? 0, hits = asks?.hits ?? 0;
    return { asks: total, fetches: total - hits, cacheHits: hits, newPages: newPages?.n ?? 0, views: views?.n ?? 0 };
  }
}
