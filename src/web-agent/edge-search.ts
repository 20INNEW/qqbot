import { sitePathOf } from './site-links.js';
import type { SqlDb } from '../db/sql.js';
import { lowInfoField } from '../../gateway/lib/qa-info.js';
import { QA_CANONICAL_PATH, parseQaPermalink } from '../../gateway/lib/qa-permalink.js';
import { validMessage } from '../../gateway/lib/public-message.js';
import { RECENT_ROW_LIMIT, type RecentQa } from './recent-qa.js';
import { GENERIC_SHORT_TOKENS, MAX_SEARCH_SOURCES, careerSearchTerms, citeIdFor, isCareerQuestion, groundedSources, groundingPrompt, isSocialTurn, mergeSources, querySkeleton, queryTokens, searchContextSources, type GroundedSource, type SearchSourceRef } from './grounding.js';

/**
 * Public search for the web / MCP agent (#326, upgraded in #22). Primary lookups use multi-term
 * SQLite FTS5 trigram MATCH ranked by bm25 (with short-term rerank boost); 2-char-only queries
 * fall back to bounded indexed scans filtered in JS. LIKE is never used.
 */
const CJK = /[\u3400-\u9fff]{3,8}/g;
const ID = /^[\w-]{1,64}$/;
const FTS_PHRASE_LIMIT = 24;
const SHORT_TERM_LIMIT = 4;
const FTS_CANDIDATES = 12;
const SHORT_ENTRY_CANDIDATES = 80;
const SHORT_QA_CANDIDATES = 120;
const HIT_LIMIT = 3;
const ASCII_SHORT = /^[a-z0-9+#]+$/;

export interface EdgeHitEntry { id: string; title: string; conclusion: string; points: string[]; asOf: string; mayExpire: boolean; url?: string }
export interface EdgeHitQa { id: string; question: string; answer: string; date: string; url?: string }
export interface EdgeHits { entries: EdgeHitEntry[]; qa: EdgeHitQa[] }
export type EdgeScope = 'all' | 'featured';

/** Longest indexed token. Retained for callers/tests inspecting a single 3+ char trigram term. */
export function ftsTerm(query: string): string | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return;
  const runs = q.match(CJK) ?? [];
  const words = q.split(/[^\p{L}\p{N}]+/u).filter(w => [...w].length >= 3 && [...w].length <= 16);
  return [...runs, ...words].sort((a, b) => [...b].length - [...a].length || a.localeCompare(b))[0];
}

/**
 * Multi-term extraction for FTS5 trigram + short-term boost/fallback (#22):
 * collects all whole 3+ char runs first so later keywords are never evicted, then evenly samples
 * overlapping 3-char trigrams across CJK runs >= 5 chars so compounds and long conversational tails stay searchable.
 */
export function ftsTerms(query: string): { strict: string[]; phrases: string[]; short: string[] } {
  const runs = queryTokens(query);
  if (!runs.length) return { strict: [], phrases: [], short: [] };
  const strict: string[] = [];
  const phrases: string[] = [];
  const short: string[] = [];
  const longCjk: string[][] = [];
  const add = (list: string[], term: string) => { if (!list.includes(term)) list.push(term); };
  for (const run of runs) {
    const chars = [...run].slice(0, 80);
    if (chars.length < 2) continue;
    if (chars.length === 2) {
      const term = chars.join('');
      if (!isSocialTurn(term) && querySkeleton(term) !== '') add(short, term);
      continue;
    }
    const whole = chars.slice(0, 32).join('');
    add(strict, whole);
    add(phrases, whole);
    if (chars.length >= 5 && /[\u3400-\u9fff]/u.test(run)) longCjk.push(chars);
  }
  const cappedStrict = strict.slice(0, FTS_PHRASE_LIMIT);
  const cappedPhrases = phrases.slice(0, FTS_PHRASE_LIMIT);
  for (let c = 0; c < longCjk.length; c++) {
    const remaining = FTS_PHRASE_LIMIT - cappedPhrases.length;
    if (remaining <= 0) break;
    // Share remaining slots across long clauses so an early verbose clause cannot starve later keywords.
    const budget = Math.max(1, Math.floor(remaining / (longCjk.length - c)));
    const chars = longCjk[c]!;
    const trigrams: string[] = [];
    for (let i = 0; i + 3 <= chars.length; i++) trigrams.push(chars.slice(i, i + 3).join(''));
    if (trigrams.length <= budget) {
      for (const t of trigrams) add(cappedPhrases, t);
    } else if (budget === 1) {
      add(cappedPhrases, trigrams[trigrams.length - 1]!);
    } else {
      for (let k = 0; k < budget; k++) {
        const idx = Math.round((k * (trigrams.length - 1)) / (budget - 1));
        add(cappedPhrases, trigrams[idx]!);
      }
    }
  }
  const cappedShort = short.length <= SHORT_TERM_LIMIT
    ? short
    : [...short.filter(t => !GENERIC_SHORT_TOKENS.has(t)), ...short.filter(t => GENERIC_SHORT_TOKENS.has(t))].slice(0, SHORT_TERM_LIMIT);
  return {
    strict: cappedStrict,
    phrases: cappedPhrases.slice(0, FTS_PHRASE_LIMIT),
    short: cappedShort,
  };
}

/** A quoted FTS5 phrase. Operators in the question stay inside the quotes. */
export function ftsMatch(term: string): string {
  return `"${term.replaceAll('"', '')}"`;
}

/** Quoted FTS5 phrases combined with AND (strict multi-term match) or OR (broad bm25 recall). */
export function ftsQuery(phrases: readonly string[], op: 'AND' | 'OR' = 'OR'): string {
  return phrases.map(ftsMatch).join(` ${op} `);
}

const entryUrl = (id: string) => ID.test(id) ? `/entries?id=${id}` : undefined;
const safePath = (url: string | null) => url && url.startsWith('/') && !url.includes('//') && !url.includes('@') ? url : undefined;

/** #1289: the link is the page's current `/qa/<code>-<slug>`, so the cited link does not cost a 301. The stored `public_qa.url` is only the fallback. */
function qaHit(q: { id: string; question: string; answer: string; asked_on: string; url: string | null }, open: ReadonlyMap<string, string>): EdgeHitQa {
  const url = open.get(q.id) ?? safePath(q.url);
  return { id: q.id, question: q.question, answer: q.answer, date: q.asked_on, ...(url ? { url } : {}) };
}

function pointsOf(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string').slice(0, 4) : [];
  } catch { return []; }
}

const ENTRY_SQL = `SELECT e.id, e.title, e.conclusion, e.points, e.as_of, e.may_expire, bm25(entries_fts) AS rank
  FROM entries_fts JOIN entries e ON e.id = entries_fts.entry_id
  WHERE entries_fts MATCH ? AND e.status = 'published' AND (? = 0 OR e.featured = 1)
  ORDER BY rank
  LIMIT ${FTS_CANDIDATES}`;
const QA_SQL = `SELECT q.id, q.question, q.answer, q.asked_on, q.url, bm25(public_qa_fts) AS rank
  FROM public_qa_fts JOIN public_qa q ON q.id = public_qa_fts.qa_id
  WHERE public_qa_fts MATCH ? AND (? = 0 OR q.visitor = 1)
  ORDER BY rank
  LIMIT ${FTS_CANDIDATES}`;
// Bounded indexed fallbacks for 2-char short terms (no LIKE, no full scan; rides entries_status_updated & public_qa_asked).
// Coverage boundary: scans only the newest 80 published entries (updated_at DESC) and 120 Q&As (asked_on DESC, id DESC).
const SHORT_ENTRY_SQL = `SELECT id, title, conclusion, points, as_of, may_expire
  FROM entries
  WHERE status = 'published' AND (? = 0 OR featured = 1)
  ORDER BY updated_at DESC
  LIMIT ${SHORT_ENTRY_CANDIDATES}`;
const SHORT_QA_SQL = `SELECT id, question, answer, asked_on, url
  FROM public_qa
  WHERE asked_on >= '' AND (? = 0 OR visitor = 1)
  ORDER BY asked_on DESC, id DESC
  LIMIT ${SHORT_QA_CANDIDATES}`;

type EntryRow = { id: string; title: string; conclusion: string; points: string; as_of: string; may_expire: number; rank?: number };
type QaRow = { id: string; question: string; answer: string; asked_on: string; url: string | null; rank?: number };

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
type ShortMatcher = (haystack: string) => boolean;
function compileShortMatchers(terms: readonly string[]): ShortMatcher[] {
  return terms.map(term => {
    if (!ASCII_SHORT.test(term)) return (haystack: string) => haystack.includes(term);
    const tail = term.endsWith('#') ? '(?![a-z+#])' : term.endsWith('+') ? '(?![a-z0-9+#])' : '(?![a-z0-9])';
    const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(term)}${tail}`);
    return (haystack: string) => re.test(haystack);
  });
}

function shortScore(matchers: readonly ShortMatcher[], primary: string, secondary: string): number {
  const head = primary.toLowerCase().normalize('NFKC');
  const body = secondary.toLowerCase().normalize('NFKC');
  let score = 0;
  for (const match of matchers) {
    if (match(head)) score += 3;
    else if (match(body)) score += 1;
  }
  return score;
}

function rankShortScored<T>(rows: readonly T[], matchers: readonly ShortMatcher[], fields: (row: T) => [string, string]): { row: T; score: number }[] {
  return rows
    .map(row => ({ row, score: shortScore(matchers, ...fields(row)) }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, HIT_LIMIT);
}

function interleaveHits<T extends { id: string }>(first: readonly T[], second: readonly T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  const push = (row: T | undefined) => {
    if (!row || seen.has(row.id) || out.length >= HIT_LIMIT) return;
    seen.add(row.id);
    out.push(row);
  };
  for (let i = 0; out.length < HIT_LIMIT && (i < first.length || i < second.length); i++) {
    push(first[i]);
    push(second[i]);
  }
  return out;
}

function isStrongStrict(term: string): boolean {
  const skel = querySkeleton(term);
  if (!skel || /^\d+$/.test(skel)) return false;
  return ASCII_SHORT.test(skel) ? [...skel].length >= 3 : [...skel].length >= 4;
}

async function resolveHits<T extends { id: string; rank?: number }>(
  ftsRows: readonly T[],
  usedBroad: boolean,
  weakStrict: boolean,
  shortTerms: readonly string[],
  matchers: readonly ShortMatcher[],
  fields: (row: T) => [string, string],
  loadShort: () => Promise<T[]>,
): Promise<T[]> {
  if (!ftsRows.length) {
    return matchers.length ? rankShortScored(await loadShort(), matchers, fields).map(item => item.row) : [];
  }
  if (!matchers.length) return ftsRows.slice(0, HIT_LIMIT);
  const scored = ftsRows.map(row => ({ row, short: shortScore(matchers, ...fields(row)) }));
  // Shift bm25 rank (lower/more negative = more relevant) into a strictly positive base so small-corpus positive ranks keep their order.
  const maxRank = Math.max(0, ...scored.map(item => item.row.rank ?? 0));
  const ftsScoreOf = (row: T) => maxRank - (row.rank ?? 0) + 1;
  const ftsHasShort = scored.some(item => item.short > 0);
  const hasSpecificShort = shortTerms.some(t => !GENERIC_SHORT_TOKENS.has(t));
  if (!usedBroad && !weakStrict && (ftsHasShort || !hasSpecificShort)) {
    return scored
      .map(({ row, short }) => ({ row, score: ftsScoreOf(row) * (1 + 0.5 * short) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, HIT_LIMIT)
      .map(item => item.row);
  }
  // Supplement with bounded 2-char recall when FTS missed all 2-char terms or only matched via weak/broad noise.
  const shortHits = rankShortScored(await loadShort(), matchers, fields);
  if (!shortHits.length) {
    return scored
      .map(({ row, short }) => ({ row, score: ftsScoreOf(row) * (1 + 0.5 * short) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, HIT_LIMIT)
      .map(item => item.row);
  }
  if (usedBroad || weakStrict) {
    const ftsById = new Map(scored.map(item => [item.row.id, item]));
    const shortPositive: { row: T; short: number; inFts: number; fts: number }[] = [];
    const seen = new Set<string>();
    for (const item of shortHits) {
      seen.add(item.row.id);
      const fts = ftsById.get(item.row.id);
      shortPositive.push({ row: item.row, short: item.score, inFts: fts ? 1 : 0, fts: fts ? ftsScoreOf(fts.row) : 0 });
    }
    for (const item of scored) {
      if (item.short <= 0 || seen.has(item.row.id)) continue;
      seen.add(item.row.id);
      shortPositive.push({ row: item.row, short: item.short, inFts: 1, fts: ftsScoreOf(item.row) });
    }
    shortPositive.sort((a, b) => b.short - a.short || b.inFts - a.inFts || b.fts - a.fts);
    const ftsZero = scored.filter(item => item.short === 0 && !seen.has(item.row.id)).map(item => item.row);
    return interleaveHits(shortPositive.map(item => item.row), ftsZero);
  }
  return interleaveHits(ftsRows.slice(0, HIT_LIMIT), shortHits.map(item => item.row));
}

/** `featured` is the visitor scope: published featured entries and visitor-visible Q&A. Accounts pass `all`. */
export async function searchCorpus(sql: SqlDb, query: string, scope: EdgeScope): Promise<EdgeHits> {
  const { strict, phrases, short } = ftsTerms(query);
  if (!phrases.length && !short.length) return { entries: [], qa: [] };
  const narrow = scope === 'featured' ? 1 : 0;
  const shortMatchers = compileShortMatchers(short);
  const weakStrict = !strict.some(isStrongStrict);
  const entryFields = (e: EntryRow): [string, string] => [e.title, `${e.conclusion}\n${e.points}`];
  const qaFields = (q: QaRow): [string, string] => [q.question, q.answer];
  let entries: EntryRow[] = [];
  let qa: QaRow[] = [];
  let entriesBroad = false;
  let qaBroad = false;
  const strictMatch = strict.length ? ftsQuery(strict, 'AND') : '';
  if (strictMatch) {
    entries = await sql.prepare(ENTRY_SQL).bind(strictMatch, narrow).all<EntryRow>();
    qa = await sql.prepare(QA_SQL).bind(strictMatch, narrow).all<QaRow>();
  }
  if (phrases.length) {
    const broadMatch = ftsQuery(phrases, 'OR');
    // Only widen to OR when strict AND returns no hits so exact multi-term matches are not diluted by partial hits.
    if (broadMatch !== strictMatch) {
      if (!entries.length) {
        entries = await sql.prepare(ENTRY_SQL).bind(broadMatch, narrow).all<EntryRow>();
        entriesBroad = true;
      }
      if (!qa.length) {
        qa = await sql.prepare(QA_SQL).bind(broadMatch, narrow).all<QaRow>();
        qaBroad = true;
      }
    }
  }
  entries = await resolveHits(entries, entriesBroad, weakStrict, short, shortMatchers, entryFields, () => sql.prepare(SHORT_ENTRY_SQL).bind(narrow).all<EntryRow>());
  qa = await resolveHits(qa, qaBroad, weakStrict, short, shortMatchers, qaFields, () => sql.prepare(SHORT_QA_SQL).bind(narrow).all<QaRow>());
  const open = await openQaPathsOrNone(sql, qa.map(q => q.id));
  return {
    entries: entries.map(e => ({ id: e.id, title: e.title, conclusion: e.conclusion, points: pointsOf(e.points), asOf: e.as_of, mayExpire: e.may_expire === 1, url: entryUrl(e.id) })),
    qa: qa.map(q => qaHit(q, open)),
  };
}

// #1194: newest public Q&A in a date window. Same rows and visitor scope as the search above; ORDER BY rides public_qa_asked.
const RECENT_SQL = `SELECT id, question, answer, asked_on FROM public_qa
  WHERE asked_on >= ? AND (? = 0 OR visitor = 1)
  ORDER BY asked_on DESC, id LIMIT ${RECENT_ROW_LIMIT}`;

// #1235 / #1775 4A: the /qa page is served from the projection (public_turns, public_messages, dashboard_messages.qa_code),
// not from public_qa. Privacy invariant: read ONLY d.id and d.qa_code from dashboard_messages; text/t/speaker always come
// from public_messages.
// The two are synced separately, so a public_qa row can name a Q&A the page no longer finds (404). A link is only
// given for a row the page itself would open, with the page's own short code.
// #1574: the slug is the pseudonymized question, which needs the nickname tables; reading them here would scan them on
// every search (test/web-agent-query-plans.ts). The corpus writers already store that path in public_qa.url
// (qaSitePath / qaPublicUrl), so it is used when it names this code; otherwise the bare /qa/<code>, which 301s.
// Never qaCanonicalPath on q.text: that is the raw question.
const OPEN_SLOTS = 50;
const OPEN_SQL = `SELECT d.id AS id, d.qa_code AS code, q.text AS title, q.t AS q_t, q.speaker AS q_speaker,
    a.id AS a_id, a.t AS a_t, a.speaker AS a_speaker, a.text AS a_text, p.url AS stored
  FROM dashboard_messages d
  JOIN public_turns t ON t.question_id = d.id
  JOIN public_messages q ON q.id = t.question_id AND q.role = 'user'
  JOIN public_messages a ON a.id = t.answer_id AND a.role = 'bot'
  LEFT JOIN public_qa p ON p.id = d.id
  WHERE d.id IN (${Array.from({ length: OPEN_SLOTS }, () => '?').join(',')}) AND d.qa_code IS NOT NULL`;
const PUBLIC_ENABLED_SQL = "SELECT value FROM kv_state WHERE namespace = 'projection' AND key = 'public_enabled'";

/**
 * The `/qa/<code>-<slug>` path (or bare `/qa/<code>`, see openPath) of each id the Q&A page can open. Ids it cannot open are absent. Both
 * messages must pass the page's own `validMessage` (speaker, time, publicRisk), the same function, not a copy.
 */
export async function openQaPaths(sql: SqlDb, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  if ((await sql.prepare(PUBLIC_ENABLED_SQL).first<{ value: string }>())?.value === '0') return out;
  for (let i = 0; i < ids.length; i += OPEN_SLOTS) {
    const chunk = ids.slice(i, i + OPEN_SLOTS);
    const slots = [...chunk, ...Array(OPEN_SLOTS - chunk.length).fill('')];
    const rows = await sql.prepare(OPEN_SQL).bind(...slots).all<{ id: string; code: string; title: string; q_t: string; q_speaker: string; a_id: string; a_t: string; a_speaker: string; a_text: string; stored: string | null }>();
    for (const r of rows) {
      const question = validMessage({ id: r.id, t: r.q_t, role: 'user', speaker: r.q_speaker, text: r.title });
      const answer = validMessage({ id: r.a_id, t: r.a_t, role: 'bot', speaker: r.a_speaker, text: r.a_text });
      if (!question || !answer) continue;
      const path = openPath(r.code, r.stored);
      if (path) out.set(r.id, path);
    }
  }
  return out;
}

/** public_qa.url when it is the canonical path of this code, else the bare code path. Undefined for a code the page cannot parse. */
function openPath(code: string, stored: string | null): string | undefined {
  if (!/^[a-f0-9]{8,23}$/.test(code)) return undefined;
  if (stored && QA_CANONICAL_PATH.test(stored) && parseQaPermalink(stored)?.code === code && stored.startsWith(`/qa/${code}-`)) return stored;
  return `/qa/${code}`;
}

/** The hit already exists without the new short link, so a failed lookup must not drop it: it keeps the stored url. */
async function openQaPathsOrNone(sql: SqlDb, ids: readonly string[]): Promise<Map<string, string>> {
  try { return await openQaPaths(sql, ids); } catch { return new Map(); }
}

/** Public Q&A asked on or after `since` (`YYYY-MM-DD`), newest first, that the Q&A page opens. Only those carry a link. */
export async function recentCorpus(sql: SqlDb, since: string, scope: EdgeScope): Promise<RecentQa[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return [];
  const rows = await sql.prepare(RECENT_SQL).bind(since, scope === 'featured' ? 1 : 0).all<{ id: string; question: string; answer: string; asked_on: string }>();
  const open = await openQaPaths(sql, rows.map(q => q.id));
  // #1642 / #1655: context-free follow-ups stay in public_qa; the recent list does not recommend them.
  return rows.flatMap(q => open.has(q.id) && !lowInfoField(q.question, q.answer).lowInfo ? [{ id: q.id, question: q.question, answer: q.answer, date: q.asked_on, url: open.get(q.id)! }] : []);
}

// #731: the reader's search results by primary key. Always five placeholders, so the statement text is fixed.
const SLOTS = Array.from({ length: MAX_SEARCH_SOURCES }, () => '?').join(',');
const ENTRY_BY_ID_SQL = `SELECT id, title, conclusion, points, as_of, may_expire FROM entries
  WHERE id IN (${SLOTS}) AND status = 'published' AND (? = 0 OR featured = 1)`;
const QA_BY_ID_SQL = `SELECT id, question, answer, asked_on, url FROM public_qa
  WHERE id IN (${SLOTS}) AND (? = 0 OR visitor = 1)`;
const slots = (ids: string[]) => [...ids, ...Array(MAX_SEARCH_SOURCES - ids.length).fill('')].slice(0, MAX_SEARCH_SOURCES);

/** Search results the reader saw, in the order given, limited to this scope. Unknown or hidden ids are dropped. */
export async function contextCorpus(sql: SqlDb, refs: readonly SearchSourceRef[], scope: EdgeScope): Promise<EdgeHits> {
  const narrow = scope === 'featured' ? 1 : 0;
  const entryIds = refs.flatMap(r => r.kind === 'entry' && ID.test(r.id) ? [r.id] : []).slice(0, MAX_SEARCH_SOURCES);
  const qaIds = refs.flatMap(r => r.kind === 'qa' && ID.test(r.id) ? [r.id] : []).slice(0, MAX_SEARCH_SOURCES);
  const entries = entryIds.length ? await sql.prepare(ENTRY_BY_ID_SQL).bind(...slots(entryIds), narrow).all<{ id: string; title: string; conclusion: string; points: string; as_of: string; may_expire: number }>() : [];
  const qa = qaIds.length ? await sql.prepare(QA_BY_ID_SQL).bind(...slots(qaIds), narrow).all<{ id: string; question: string; answer: string; asked_on: string; url: string | null }>() : [];
  const open = await openQaPathsOrNone(sql, qa.map(q => q.id));
  const order = <T extends { id: string }>(ids: string[], rows: T[]) => ids.flatMap(id => rows.filter(r => r.id === id));
  return {
    entries: order(entryIds, entries).map(e => ({ id: e.id, title: e.title, conclusion: e.conclusion, points: pointsOf(e.points), asOf: e.as_of, mayExpire: e.may_expire === 1, url: entryUrl(e.id) })),
    qa: order(qaIds, qa).map(q => qaHit(q, open)),
  };
}

export function visibleHits(query: string, hits: EdgeHits): EdgeHits {
  const ids = new Set(groundedSources(query, hits).map(s => s.citeId));
  return {
    entries: hits.entries.filter(e => ids.has(citeIdFor('entry', e.id))),
    qa: hits.qa.filter(c => ids.has(citeIdFor('qa', c.id))),
  };
}

const LABEL_MAX = 80;
export function sourceMarkdown(title: string, url: string): string {
  const flat = title.replace(/[\r\n\t]+/g, ' ').replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]').trim();
  const chars = [...(flat || '来源')];
  const label = chars.length > LABEL_MAX ? `${chars.slice(0, LABEL_MAX).join('')}…` : chars.join('');
  return `[${label}](${url})`;
}

/** Keep in step with tools.ts `sourceLine`. The Worker bundle does not import that module. */
export function sourceAppendix(text: string, sources: readonly { title: string; url: string; subtitle?: string }[]): string {
  if (!text) return text;
  const missing = sources.filter(s => s.url && !text.includes(sourceMarkdown(s.title, s.url)));
  if (!missing.length) return text;
  const line = (source: { title: string; url: string; subtitle?: string }) => {
    const link = sourceMarkdown(source.title, source.url);
    const note = source.subtitle?.replace(/[\r\n]+/g, ' ').trim();
    return note ? `${link}\n${note}` : link;
  };
  return `${text}\n\n来源：\n${missing.map(line).join('\n')}`;
}

export interface PreparedRetrieval { block: string; sources: GroundedSource[]; career?: boolean }

/** Career questions (#1195) also look up their topic words, so a long question that matches nothing as a whole still finds the interview posts. */
async function careerSources(sql: SqlDb, query: string, scope: EdgeScope): Promise<GroundedSource[]> {
  const out: GroundedSource[] = [];
  for (const term of careerSearchTerms(query, 3).slice(0, CAREER_TERM_LIMIT)) {
    try {
      for (const s of groundedSources(term, await searchCorpus(sql, term, scope), 0)) if (!out.some(o => o.citeId === s.citeId)) out.push(s);
    } catch { /* one failed lookup must not drop the others */ }
    if (out.length >= CAREER_SOURCE_LIMIT) break;
  }
  return out.slice(0, CAREER_SOURCE_LIMIT);
}
const CAREER_TERM_LIMIT = 4;
const CAREER_SOURCE_LIMIT = 5;

/** One pre-search. Greetings produce no block. The tool uses {@link searchCorpus} again on its own query.
 * `fromSearch` (#731) are the reader's search results: first, and not cut by relevance. */
export async function prepareRetrieval(sql: SqlDb, query: string, scope: EdgeScope, fromSearch?: readonly SearchSourceRef[]): Promise<PreparedRetrieval> {
  let given: GroundedSource[] = [];
  if (fromSearch?.length) {
    try { given = searchContextSources(await contextCorpus(sql, fromSearch, scope)); } catch { given = []; }
  }
  let own: GroundedSource[] = [];
  if (!isSocialTurn(query)) {
    try { own = groundedSources(query, await searchCorpus(sql, query, scope)); } catch { own = []; }
  }
  const career = isCareerQuestion(query);
  const sources = mergeSources(given, career ? mergeSources(own, await careerSources(sql, query, scope)) : own);
  return { block: groundingPrompt(sources, career), sources, ...(career ? { career } : {}) };
}

/** Tool text. The same shape as the origin's public-search tool, without importing that module (it reads the local snapshot). */
export function formatHits(hits: EdgeHits): string {
  return [
    ...hits.entries.map(e => `【条目 DATA】${e.title}\n结论：${e.conclusion}\n${e.points.map(p => `- ${p}`).join('\n')}\n信息截至 ${e.asOf}${e.mayExpire ? '（可能过期）' : ''}${e.url ? `\n链接：${sitePathOf(e.url)}` : ''}`),
    ...hits.qa.map(c => `【公开问答 DATA ${c.date}】\n问：${c.question}\n答：${c.answer}${c.url ? `\n链接：${sitePathOf(c.url)}` : ''}`),
  ].join('\n\n---\n\n');
}

export const SEARCH_SQL = { recent: RECENT_SQL, open: OPEN_SQL, entries: ENTRY_SQL, qa: QA_SQL, shortEntries: SHORT_ENTRY_SQL, shortQa: SHORT_QA_SQL, entriesById: ENTRY_BY_ID_SQL, qaById: QA_BY_ID_SQL };
