/**
 * #334 第 3 项: entry distillation and automatic publishing for the cloud groups, on the group Worker's Cron Trigger
 * (src/group-agent/content-jobs.ts). Same rules as the bot's distill.ts and auto-publish.ts (distill-core.ts,
 * entry-rules.ts, checks.ts), against D1 instead of the bot's entry store or its startup cache:
 *
 * - Input: the reviewed public projection in D1 (0013 public_messages and public_turns), restricted to messages of
 *   the given groups (dashboard_messages.group_id) in the last `days` days. Rows are filtered and cleaned the way
 *   the public route shows them (gateway/worker/public-projection-route.js). Speakers never reach the prompt.
 * - Output: the entry tables (0004), the same statements the bot sends through the entries endpoint (write-sql.ts).
 *   New entries are drafts; an update of a published entry is a pending revision for an admin.
 * - An update is planned from the entry the model was shown; the batch first checks that its status and updated_at
 *   did not change since then (cloud_batch_guard), so an admin's edit, publish or take-down in between wins and the batch is retried.
 * - Automatic publishing: drafts that cite at least one message of these groups, pass the privacy check, and whose
 *   every source is in public_sources right now. The bot leaves such drafts alone (QQBOT_CLOUD_CONTENT=1).
 *   Publishing is conditional on the draft being unchanged since it was checked.
 * - The failure streak is the bot's (three tries, then the oldest source is skipped), kept in cloud_content_meta,
 *   not in the bot's distill_state keys. One run at a time (lease). Logs carry counts and codes only.
 *
 * No Node or config imports: the Worker bundles this file.
 */
import type { SqlDb, SqlStatement, SqlValue } from '../db/sql.js';
import { acquireLease, releaseLease } from '../db/job-leases.js';
import { getKv, setKvStmt } from '../db/kv-state.js';
import { bumpProjectionRevision } from '../db/projection-revision.js';
import type { Conversation } from '../dashboard/projection-core.js';
import { publicRisk, cleanPublicText } from '../dashboard/public-sanitizer.js';
import { parseModelJson } from '../dashboard/model-json.js';
import type { ContentGenerate } from '../dashboard/cloud-knowledge.js';
import { entryChecks } from './checks.js';
import { DISTILL_MAX_FAILURES, DISTILL_SYSTEM, distillBackoffMs, distillReplyProblem, planDistillBatch, sourcesOf, type Source } from './distill-core.js';
import type { Entry, EntryStatus } from './entry-rules.js';
import { REVIEW_LOG, type Stmt } from './write-sql.js';

const AUTO_PUBLISH_MAX = 40;

export interface CloudEntriesOptions {
  sql: SqlDb;
  groups: readonly number[];
  generate: ContentGenerate;
  /** The report calendar (dashboard.reportTimeZone on the bot): an entry's asOf is the newest source's day in it. */
  zone: string;
  /** Days of public messages read, today included. */
  days: number;
  now?: () => number;
  maxBatches?: number;
  budgetMs?: number;
  /** false: distill only (dashboard.entries.autoPublish is false on the bot). */
  autoPublish?: boolean;
}

export interface CloudEntriesResult {
  status: 'not_configured' | 'locked' | 'backoff_pending' | 'no_new_sources' | 'ok' | 'error';
  reason?: string;
  gaveUp?: boolean;
  created: number;
  updated: number;
  pending: number;
  skipped: number;
  scanned: number;
  batches: number;
  published: number;
}

interface EntriesState { head?: string; failures?: number; retryAt?: string }

const IN_CHUNK = 90;
const DAY_MS = 86_400_000;
const MAX_ANSWER_CHARS = 4000;
const BATCH_SIZE = 6;
const ENTRIES_SHOWN = 200;
const ENTRIES_LEASE_MS = 14 * 60_000;
const ENTRIES_LEASE_JOB = 'cloud_entries';
const CONTENT_NAMESPACE = 'cloud_content';
export const ENTRIES_MAX_BATCHES = 4;
export const DISTILL_TIMEOUT_MS = 180_000;
const HEX24 = /^[0-9a-f]{24}$/;
const marks = (n: number) => Array(n).fill('?').join(', ');

export const ENTRIES_SQL = {
  publicSince: 'SELECT id, t, role, speaker, text FROM public_messages WHERE t >= ? ORDER BY t, id',
  groupsOf: (n: number) => `SELECT id, group_id FROM dashboard_messages WHERE id IN (${marks(n)})`,
  turns: (n: number) => `SELECT question_id, answer_id, linked_by, context_ids FROM public_turns WHERE question_id IN (${marks(n)})`,
  done: (n: number) => `SELECT source_id FROM distill_sources WHERE source_id IN (${marks(n)})`,
  shown: 'SELECT id, title, conclusion, type, updated_at FROM entries WHERE status = ? ORDER BY updated_at DESC, id LIMIT ?',
  entries: (n: number) => `SELECT id, title, conclusion, points, type, discussion, topic_id, step, as_of, may_expire, status, featured, created_at, updated_at FROM entries WHERE id IN (${marks(n)})`,
  drafts: "SELECT id, title, conclusion, points, type, discussion, topic_id, step, as_of, may_expire, status, featured, created_at, updated_at FROM entries WHERE status = 'draft' ORDER BY updated_at DESC, id",
  sources: (n: number) => `SELECT entry_id, source_id FROM entry_sources WHERE entry_id IN (${marks(n)}) ORDER BY entry_id, source_id`,
  related: (n: number) => `SELECT entry_id, related_id FROM entry_related WHERE entry_id IN (${marks(n)}) ORDER BY entry_id, related_id`,
  publicSources: (n: number) => `SELECT id FROM public_messages WHERE id IN (${marks(n)})`,
  guard: "INSERT INTO kv_state (namespace, key, value, updated_at) SELECT '', '', '', '' WHERE NOT EXISTS (SELECT 1 FROM entries WHERE id = ? AND status = ? AND updated_at = ?)",
  giveUp: "INSERT OR IGNORE INTO distill_sources(source_id,outcome,reason,at) VALUES (?, 'skipped', ?, ?)",
  publish: "UPDATE entries SET status = 'published', updated_at = ? WHERE id = ? AND status = 'draft' AND updated_at = ?",
  publishLog: "INSERT INTO entry_revisions(entry_id,at,summary) SELECT id, ?, ? FROM entries WHERE id = ? AND status = 'published' AND updated_at = ?",
} as const;

async function inChunks<T>(ids: readonly string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += IN_CHUNK) out.push(...await read(unique.slice(i, i + IN_CHUNK)));
  return out;
}

/** YYYY-MM-DD of an instant in `zone` (src/report-time.ts dayIn, without the config import). */
export function dayInZone(zone: string): (t: string) => string {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: zone });
  return t => format.format(new Date(t));
}

/** Ids of the messages among `ids` stored for one of `groups`. */
export async function ofGroups(sql: SqlDb, ids: readonly string[], groups: readonly number[]): Promise<Set<string>> {
  const rows = await inChunks(ids, chunk => sql.prepare(ENTRIES_SQL.groupsOf(chunk.length)).bind(...chunk).all<{ id: string; group_id: number | null }>());
  return new Set(rows.filter(r => r.group_id !== null && groups.includes(Number(r.group_id))).map(r => String(r.id)));
}

/**
 * The public conversations of `groups` since `since`, the way the public route builds them (conversationsOf in
 * gateway/worker/public-projection-route.js). A turn is looked up by its question; the review job writes a turn
 * only when both sides are public, so no visible answer belongs to a turn whose question is hidden.
 */
export async function cloudConversations(sql: SqlDb, groups: readonly number[], since: string): Promise<Conversation[]> {
  const rows = await sql.prepare(ENTRIES_SQL.publicSince).bind(since).all<Record<string, SqlValue>>();
  const messages = rows.flatMap(r => {
    const id = String(r.id), role = r.role, speaker = String(r.speaker), text = String(r.text), t = String(r.t);
    if (!HEX24.test(id) || (role !== 'user' && role !== 'bot')) return [];
    if (role === 'user' && !/^群友\d{1,6}$/.test(speaker)) return [];
    if (role === 'bot' && speaker !== 'bot') return [];
    if (!Number.isFinite(Date.parse(t)) || publicRisk(text)) return [];
    return [{ id, t, role: role as 'user' | 'bot', speaker, text: cleanPublicText(text) }];
  });
  const own = await ofGroups(sql, messages.map(m => m.id), groups);
  const visible = messages.filter(m => own.has(m.id));
  const map = new Map(visible.map(m => [m.id, m]));
  const turns = await inChunks(visible.map(m => m.id), chunk => sql.prepare(ENTRIES_SQL.turns(chunk.length)).bind(...chunk).all<Record<string, string>>());
  const grouped = new Set<string>(), orphaned = new Set<string>(), out: Conversation[] = [];
  for (const turn of turns) {
    const question = map.get(turn.question_id), answer = map.get(turn.answer_id);
    if (!question || !answer || question.role !== 'user' || answer.role !== 'bot') { orphaned.add(turn.question_id); orphaned.add(turn.answer_id); continue; }
    grouped.add(question.id); grouped.add(answer.id);
    out.push({ kind: 'qa', id: question.id, t: answer.t, question, answer, linkedBy: turn.linked_by === 'legacy' ? 'legacy' : 'recorded' });
  }
  for (const m of visible) if (!grouped.has(m.id) && !orphaned.has(m.id)) out.push({ kind: 'standalone', id: m.id, t: m.t, message: m });
  return out.sort((a, b) => b.t.localeCompare(a.t) || a.id.localeCompare(b.id));
}

type EntryRow = Record<string, SqlValue>;
/** Full entries with their sources and related ids. Revisions are not read: nothing here needs them. */
async function readEntries(sql: SqlDb, rows: EntryRow[]): Promise<Entry[]> {
  const ids = rows.map(r => String(r.id));
  const sources = new Map<string, string[]>(), related = new Map<string, string[]>();
  for (const r of await inChunks(ids, chunk => sql.prepare(ENTRIES_SQL.sources(chunk.length)).bind(...chunk).all<{ entry_id: string; source_id: string }>())) (sources.get(r.entry_id) ?? sources.set(r.entry_id, []).get(r.entry_id)!).push(r.source_id);
  for (const r of await inChunks(ids, chunk => sql.prepare(ENTRIES_SQL.related(chunk.length)).bind(...chunk).all<{ entry_id: string; related_id: string }>())) (related.get(r.entry_id) ?? related.set(r.entry_id, []).get(r.entry_id)!).push(r.related_id);
  return rows.map(r => ({
    id: String(r.id), title: String(r.title), conclusion: String(r.conclusion), points: JSON.parse(String(r.points)), type: r.type as Entry['type'],
    discussion: r.discussion ? JSON.parse(String(r.discussion)) : null, topicId: r.topic_id === null ? null : String(r.topic_id), step: r.step === null ? null : Number(r.step),
    asOf: String(r.as_of), mayExpire: Number(r.may_expire) === 1, status: r.status as EntryStatus, featured: Number(r.featured) === 1,
    createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    sourceIds: [...(sources.get(String(r.id)) ?? [])].sort(), relatedIds: [...(related.get(String(r.id)) ?? [])].sort(), revisions: [],
  }));
}

async function loadState(sql: SqlDb): Promise<EntriesState> {
  const raw = await getKv(sql, CONTENT_NAMESPACE, 'entries_state');
  try { return raw ? JSON.parse(raw) ?? {} : {}; } catch { return {}; }
}
const stateStatement = (sql: SqlDb, state: EntriesState, at: string) => setKvStmt(sql, CONTENT_NAMESPACE, 'entries_state', JSON.stringify(state), at);
const prepared = (sql: SqlDb, stmts: Stmt[]): SqlStatement[] => stmts.map(s => sql.prepare(s.sql).bind(...s.params));

/**
 * Shown to the model: drafts and published entries, newest first, like store.list() without hidden ones. `seen` is
 * each one's status and updated_at before the model call: an update is written only if they still hold then.
 */
async function shownEntries(sql: SqlDb): Promise<{ shown: { id: string; title: string; conclusion: string; type: string }[]; seen: Map<string, { status: string; updatedAt: string }> }> {
  const rows: Record<string, string>[] = [];
  for (const status of ['draft', 'published']) rows.push(...(await sql.prepare(ENTRIES_SQL.shown).bind(status, ENTRIES_SHOWN).all<Record<string, string>>()).map(r => ({ ...r, status })));
  const top = rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id)).slice(0, ENTRIES_SHOWN);
  return {
    shown: top.map(r => ({ id: r.id, title: r.title, conclusion: r.conclusion, type: r.type })),
    seen: new Map(top.map(r => [r.id, { status: r.status, updatedAt: r.updated_at }])),
  };
}

type BatchOutcome = { done: true; counts: { created: number; updated: number; pending: number; skipped: number } } | { done: false; reason: string; gaveUp?: boolean };

async function distillBatch(opts: CloudEntriesOptions, batch: Source[], state: EntriesState, now: number): Promise<BatchOutcome> {
  const { sql } = opts;
  const at = new Date(now).toISOString();
  const fail = async (reason: string): Promise<BatchOutcome> => {
    const head = batch[0].id;
    const failures = (state.head === head ? Number(state.failures ?? 0) : 0) + 1;
    if (failures >= DISTILL_MAX_FAILURES) {
      // Give up on the oldest source only; the rest are retried in the next batch.
      await sql.batch([sql.prepare(ENTRIES_SQL.giveUp).bind(head, `failed:${reason}`.slice(0, 60), at), stateStatement(sql, {}, at)]);
      for (const key of Object.keys(state) as (keyof EntriesState)[]) delete state[key];
      return { done: false, reason, gaveUp: true };
    }
    Object.assign(state, { head, failures, retryAt: new Date(now + distillBackoffMs(failures)).toISOString() });
    await stateStatement(sql, state, at).run();
    return { done: false, reason };
  };
  const { shown, seen } = await shownEntries(sql);
  let parsed: any;
  try {
    parsed = parseModelJson(await opts.generate(DISTILL_SYSTEM, JSON.stringify({ sources: batch.map(({ id, kind, text }) => ({ id, kind, text })), existingEntries: shown }), DISTILL_TIMEOUT_MS));
  } catch (e) { return fail(e instanceof SyntaxError ? 'invalid_json' : 'model_error'); }
  const problem = distillReplyProblem(parsed, batch, shown);
  if (problem) return fail(problem);
  const updateIds = parsed.results.filter((r: any) => r.action === 'update').map((r: any) => String(r.entryId));
  const existing = new Map((await readEntries(sql, await inChunks(updateIds, chunk => sql.prepare(ENTRIES_SQL.entries(chunk.length)).bind(...chunk).all<EntryRow>()))).map(e => [e.id, e]));
  let planned: ReturnType<typeof planDistillBatch>;
  try {
    planned = planDistillBatch(parsed.results, id => existing.get(id), at, new Map(batch.map(s => [s.id, s])), dayInZone(opts.zone));
  } catch { return fail('write:invalid'); }
  // distillReplyProblem only lets through updates of shown entries, so each has a `seen` row.
  const guards = [...new Set<string>(updateIds)].map(id => sql.prepare(ENTRIES_SQL.guard).bind(id, seen.get(id)!.status, seen.get(id)!.updatedAt));
  const needsBump = planned.stmts.some(s => !/^UPDATE entries SET pending_payload=/i.test(s.sql) && /\b(?:insert\s+into|update|delete\s+from)\s+(?:entries|entry_sources|entry_related|entry_revisions)\b/i.test(s.sql));
  try {
    await sql.batch([
      ...guards,
      ...prepared(sql, planned.stmts),
      stateStatement(sql, {}, at),
      ...(needsBump ? [bumpProjectionRevision(sql, 'entries', at)] : []),
    ]);
  } catch { return fail('write'); }
  for (const key of Object.keys(state) as (keyof EntriesState)[]) delete state[key];
  return { done: true, counts: planned.counts };
}

/** auto-publish.ts planAutoPublish for the drafts that cite these groups, checked against D1's public sources. */
async function autoPublishCloud(sql: SqlDb, groups: readonly number[], now: number): Promise<number> {
  const drafts = await readEntries(sql, await sql.prepare(ENTRIES_SQL.drafts).all<EntryRow>());
  if (!drafts.length) return 0;
  const sourceIds = drafts.flatMap(e => e.sourceIds);
  const cloud = await ofGroups(sql, sourceIds, groups);
  const mine = drafts.filter(e => e.sourceIds.some(id => cloud.has(id)));
  if (!mine.length) return 0;
  const publicIds = new Set((await inChunks(mine.flatMap(e => e.sourceIds), chunk => sql.prepare(ENTRIES_SQL.publicSources(chunk.length)).bind(...chunk).all<{ id: string }>())).map(r => String(r.id)));
  const date = new Date(now);
  const ready = mine.filter(e => entryChecks(e, publicIds, date).every(c => (c.kind !== 'privacy' && c.kind !== 'sources') || c.ok)).slice(0, AUTO_PUBLISH_MAX);
  if (!ready.length) return 0;
  const at = date.toISOString();
  const statements = ready.flatMap(e => [
    sql.prepare(ENTRIES_SQL.publish).bind(at, e.id, e.updatedAt),
    sql.prepare(ENTRIES_SQL.publishLog).bind(at, REVIEW_LOG.autoPublish, e.id, at),
  ]);
  const results = await sql.batch([...statements, bumpProjectionRevision(sql, 'entries', at)]);
  return results.slice(0, statements.length).filter((_, i) => i % 2 === 0).reduce((n, r) => n + r.changes, 0);
}

export async function runCloudEntries(opts: CloudEntriesOptions): Promise<CloudEntriesResult> {
  const { sql } = opts;
  const groups = [...new Set(opts.groups)].sort((a, b) => a - b);
  const result: CloudEntriesResult = { status: 'not_configured', created: 0, updated: 0, pending: 0, skipped: 0, scanned: 0, batches: 0, published: 0 };
  if (!groups.length) return result;
  const clock = opts.now ?? Date.now;
  const started = clock();
  const leaseOwner = crypto.randomUUID();
  const lease = await acquireLease(sql, { jobName: ENTRIES_LEASE_JOB, owner: leaseOwner, ttlMs: ENTRIES_LEASE_MS, nowMs: started });
  if (!lease) return { ...result, status: 'locked' };
  try {
    const state = await loadState(sql);
    if (state.retryAt && started < Date.parse(state.retryAt)) result.status = 'backoff_pending';
    else {
      const days = Math.min(31, Math.max(1, Math.floor(opts.days || 7)));
      const since = new Date(started - days * DAY_MS).toISOString();
      const conversations = await cloudConversations(sql, groups, since);
      const done = new Set((await inChunks(conversations.map(c => c.id), chunk => sql.prepare(ENTRIES_SQL.done(chunk.length)).bind(...chunk).all<{ source_id: string }>())).map(r => String(r.source_id)));
      const pending = sourcesOf(conversations.filter(c => !done.has(c.id)), MAX_ANSWER_CHARS).sort((a, b) => a.t.localeCompare(b.t) || a.id.localeCompare(b.id));
      result.status = 'no_new_sources';
      const maxBatches = opts.maxBatches ?? ENTRIES_MAX_BATCHES, budget = opts.budgetMs ?? 10 * 60_000;
      while (pending.length && result.batches < maxBatches && clock() - started < budget) {
        const batch = pending.splice(0, BATCH_SIZE);
        result.batches++;
        const outcome = await distillBatch(opts, batch, state, clock());
        if (!outcome.done) { Object.assign(result, { status: 'error', reason: outcome.reason, ...(outcome.gaveUp ? { gaveUp: true } : {}) }); break; }
        result.status = 'ok';
        result.scanned += batch.length;
        for (const k of ['created', 'updated', 'pending', 'skipped'] as const) result[k] += outcome.counts[k];
      }
    }
    // Like distillOnce: the sweep runs whatever the distill round did.
    if (opts.autoPublish !== false) result.published = await autoPublishCloud(sql, groups, clock());
    return result;
  } finally {
    await releaseLease(sql, { jobName: ENTRIES_LEASE_JOB, owner: leaseOwner });
  }
}
