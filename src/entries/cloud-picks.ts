/**
 * #334 第 5 项: picks (#220) nominated by the group Worker (content-jobs.ts, CLOUD_CONTENT=picks), against the D1 entry
 * tables (0004) and the public projection (0013). The bot's nominatePicks without the bot:
 *
 * - Global, like the bot's: every published entry visitors can open on staging (every source in `public_sources`, no
 *   public risk), not only the cloud groups'. With QQBOT_CLOUD_CONTENT=1 the bot stops nominating altogether, so only
 *   one side nominates.
 * - Once per calendar day (REPORT_TIME_ZONE), on the same `distill_state` key `picks_last_day` the bot uses, so a day the
 *   bot already nominated is not nominated again. Same prompt, candidates and checks (picks-core.ts), same statements
 *   (write-sql.ts nominateStatements). A nomination changes nothing for visitors; an admin confirms it.
 * - The write batch starts with a check that the day is still open (cloud_batch_guard): a run that loses a race rolls
 *   back. An entry is nominated at most once (entry_nominations primary key).
 * - An invalid answer or a failed call writes nothing; the next hourly trigger tries again. Logs carry counts and codes.
 *
 * No Node or config imports: the Worker bundles this file.
 */
import type { SqlDb, SqlValue } from '../db/sql.js';
import { parseModelJson } from '../dashboard/model-json.js';
import type { ContentGenerate } from '../dashboard/cloud-knowledge.js';
import { dayInZone } from './cloud-distill.js';
import { PICKS_MAX_OFFERED, PICKS_SYSTEM, PICKS_WINDOW_MS, checkPicks, entryRisky, pickCandidates, picksPrompt, type PickCandidate } from './picks-core.js';
import { nominateStatements, setStateStatement, type Stmt } from './write-sql.js';

export interface CloudPicksOptions {
  sql: SqlDb;
  generate: ContentGenerate;
  zone: string;
  perDay?: number;
  now?: () => number;
}

export type CloudPicksResult =
  | { status: 'ok'; nominated: number; offered: number }
  | { status: 'skipped'; reason: 'already_today' | 'no_candidates' }
  | { status: 'error'; reason: 'invalid_json' | 'model_error' | 'schema' | 'unknown_entry' | 'reason' };

export const PICKS_TIMEOUT_MS = 180_000;
const IN_CHUNK = 90;
const marks = (n: number) => Array(n).fill('?').join(', ');

export const PICKS_SQL = {
  lastDay: "SELECT value FROM kv_state WHERE namespace = 'distill' AND key = 'picks_last_day'",
  // Published entries updated in the window, newest first (entries_status_updated). The week's entries only.
  recent: 'SELECT id, title, conclusion, points, type, discussion, may_expire, featured, updated_at FROM entries WHERE status = ? AND updated_at >= ? ORDER BY updated_at DESC, id',
  nominated: (n: number) => `SELECT id AS entry_id FROM entries WHERE id IN (${marks(n)}) AND nominated_at IS NOT NULL`,
  sources: (n: number) => `SELECT entry_id, source_id FROM entry_sources WHERE entry_id IN (${marks(n)})`,
  public: (n: number) => `SELECT id FROM public_messages WHERE id IN (${marks(n)})`,
  // Rolls the batch back when the day was nominated since this run read it (the bot, or another run).
  guard: "INSERT INTO kv_state (namespace, key, value, updated_at) SELECT '', '', '', '' WHERE EXISTS (SELECT 1 FROM kv_state WHERE namespace = 'distill' AND key = 'picks_last_day' AND value = ?)",
} as const;

async function inChunks<T>(ids: readonly string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += IN_CHUNK) out.push(...await read(unique.slice(i, i + IN_CHUNK)));
  return out;
}

function json<T>(text: SqlValue, fallback: T): T {
  try { return text == null ? fallback : JSON.parse(String(text)) as T; } catch { return fallback; }
}

/** What visitors can open (src/entries/public.ts visibleEntries, scope all), among the recent published entries. */
async function visibleRecent(sql: SqlDb, since: string): Promise<PickCandidate[]> {
  const rows = await sql.prepare(PICKS_SQL.recent).bind('published', since).all<Record<string, SqlValue>>();
  const ids = rows.map(r => String(r.id));
  const sources = new Map<string, string[]>();
  for (const r of await inChunks(ids, chunk => sql.prepare(PICKS_SQL.sources(chunk.length)).bind(...chunk).all<{ entry_id: string; source_id: string }>())) {
    sources.set(String(r.entry_id), [...(sources.get(String(r.entry_id)) ?? []), String(r.source_id)]);
  }
  const all = [...new Set([...sources.values()].flat())];
  const visible = new Set((await inChunks(all, chunk => sql.prepare(PICKS_SQL.public(chunk.length)).bind(...chunk).all<{ id: string }>())).map(r => String(r.id)));
  return rows.flatMap(r => {
    const own = sources.get(String(r.id)) ?? [];
    if (!own.length || !own.every(id => visible.has(id))) return [];
    const text = { title: String(r.title), conclusion: String(r.conclusion), points: json<string[]>(r.points, []), discussion: json<{ sides: { label: string; reasons: string[] }[]; consensus: string } | null>(r.discussion, null) };
    if (!Array.isArray(text.points) || entryRisky(text)) return [];
    return [{ id: String(r.id), title: text.title, conclusion: text.conclusion, type: String(r.type), mayExpire: Number(r.may_expire) === 1, featured: Number(r.featured) === 1, updatedAt: String(r.updated_at) }];
  });
}

const prepared = (sql: SqlDb, stmts: Stmt[]) => stmts.map(s => sql.prepare(s.sql).bind(...s.params));

/** Guarded write: false when the day was nominated in the meantime (the batch rolled back). */
async function write(sql: SqlDb, today: string, stmts: Stmt[]): Promise<boolean> {
  try {
    await sql.batch([sql.prepare(PICKS_SQL.guard).bind(today), ...prepared(sql, stmts)]);
    return true;
  } catch (error) {
    if ((await sql.prepare(PICKS_SQL.lastDay).first<{ value: string }>())?.value === today) return false;
    throw error;
  }
}

export async function runCloudPicks(opts: CloudPicksOptions): Promise<CloudPicksResult> {
  const { sql } = opts;
  const now = (opts.now ?? Date.now)();
  const perDay = Number.isSafeInteger(opts.perDay) && opts.perDay! >= 1 && opts.perDay! <= 20 ? opts.perDay! : 3;
  const today = dayInZone(opts.zone)(new Date(now).toISOString());
  if ((await sql.prepare(PICKS_SQL.lastDay).first<{ value: string }>())?.value === today) return { status: 'skipped', reason: 'already_today' };

  const recent = await visibleRecent(sql, new Date(now - PICKS_WINDOW_MS).toISOString());
  const nominated = new Set((await inChunks(recent.map(e => e.id), chunk => sql.prepare(PICKS_SQL.nominated(chunk.length)).bind(...chunk).all<{ entry_id: string }>())).map(r => String(r.entry_id)));
  const candidates = pickCandidates(recent, nominated, now, PICKS_MAX_OFFERED);
  if (!candidates.length) {
    return await write(sql, today, [setStateStatement('picks_last_day', today)]) ? { status: 'skipped', reason: 'no_candidates' } : { status: 'skipped', reason: 'already_today' };
  }

  let parsed: unknown;
  try {
    parsed = parseModelJson(await opts.generate(PICKS_SYSTEM, picksPrompt(perDay, candidates), PICKS_TIMEOUT_MS));
  } catch (error) { return { status: 'error', reason: error instanceof SyntaxError ? 'invalid_json' : 'model_error' }; }
  const checked = checkPicks(parsed, new Set(candidates.map(e => e.id)), perDay);
  if (!('picks' in checked)) return { status: 'error', reason: checked.reason };
  if (!await write(sql, today, nominateStatements(checked.picks, new Date(now).toISOString(), today))) return { status: 'skipped', reason: 'already_today' };
  return { status: 'ok', nominated: checked.picks.length, offered: candidates.length };
}
