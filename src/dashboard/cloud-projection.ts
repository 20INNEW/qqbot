/**
 * #334 step 2: the cloud review job. Runs on the group Worker's Cron Trigger (src/group-agent/worker.ts) when
 * CLOUD_REVIEW=on. For the cloud groups it does what public-service.ts does on the Mac: candidates, model review,
 * merged approvals, the curated public snapshot, and writes the result into the 0013 tables the public routes read.
 *
 * Inputs: dashboard_messages (0014, desensitized), the review store (0015), and the raw rows of the groups'
 * R2 segments (cloud-groups/<groupId>/sessions/). The raw rows are needed: the public text is cleanPublicText of the
 * raw text (the stored text is only an integrity witness), and Q/A pairing joins on userId and turnId, which the
 * desensitized store does not keep. Raw text is read, never written to the public tables.
 * #1172 第 2 步: when every group is whole in D1 group_messages (0050, its backfill complete), the raw rows come from
 * there instead (readD1Raw: same rows, same ids, same order); otherwise, or when D1 fails, from R2 as before.
 *
 * Incremental: only the last `days` store-calendar days are rebuilt (one more day is read for pairing context).
 * Rows of older days, and rows the origin copied before the switch, are left as they are. A run is skipped when the
 * listed segment keys, the review revision, the window and the review slot are unchanged. Only rows whose content
 * changed are written; rows of the window that no longer qualify are deleted. Every statement uses an index
 * (test/cloud-review.ts). No log line carries ids, text or group numbers.
 *
 * #334 第 5 项: with `qa` (CLOUD_CONTENT=qa) the same run keeps the web agent's search corpus (0006 public_qa and its
 * trigram rows) on the public Q&A of the window, the way the bot's corpus sync (#730) does for its own groups: one row
 * per Q&A whose question is in scope, upserted when it changed, removed with its trigram row when the Q&A is no longer
 * public (orphans included). The short code is the one in qa_codes, assigned here when the Q&A has none yet.
 *
 * No Node or config imports: the Worker bundles this file.
 */
import type { SqlDb, SqlStatement, SqlValue } from '../db/sql.js';
import { bumpProjectionRevision } from '../db/projection-revision.js';
import type { SessionEntry } from '../session-types.js';
import type { DashMessage } from './store-types.js';
import type { KnowledgeItem } from './knowledge-types.js';
import { jevDerived } from '../jev-boundary.js';
import { auditOnlyRow, messageIdAsync, storeDayOf } from './message-rules.js';
import { buildConversationsWith, curateSnapshotWith, projectPublicWith, sourceUnitsWith, type PublicApprovals, type ReviewUnit } from './projection-core.js';
import { POLICY, mergeApprovals, reviewAuditFromRecord, reviewHashAsync, runReviewWith, scheduleSlot, sha256Hex, type Decision, type ReviewChanges, type ReviewState, type ReviewStore } from './review-core.js';
import { cloudGroupPrefix, parseObjectKey, sha256Hex as sha256Bytes } from '../sessions/r2-segments.js';
import { canonical, corpusRowOf, ftsBody, qaSitePath, type CorpusRow } from '../web-agent/corpus-row.js';
import { readNicknameMaps } from './nicknames.js';
import { daysRows, daysStamp, groupsComplete } from '../group-agent/group-messages.js';
import { hexPrefixUpper } from '../../gateway/lib/id-prefix.js';
import { pickQaCode, questionPrefixCounts } from '../../gateway/lib/qa-code-pick.js';
import type { Conversation } from './projection-core.js';

/** The part of a Workers R2 binding this job uses. */
export interface RawBucket {
  list(options: { prefix: string; startAfter?: string; cursor?: string }): Promise<{ objects: { key: string }[]; truncated: boolean; cursor?: string }>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
}

export interface CloudReviewModel {
  generate: (system: string, prompt: string, timeout: number) => Promise<string>;
  /** Filled in by generate with the provider and model that answered. */
  model: { provider: string; id: string };
}

export interface CloudReviewOptions {
  sql: SqlDb;
  bucket: RawBucket;
  groups: readonly number[];
  /** Store-calendar days rebuilt each run, today included. */
  days: number;
  /** Report calendar for review slots (dashboard.reportTimeZone on the bot). */
  zone: string;
  now?: () => number;
  /** Absent: build only, no model review. */
  review?: CloudReviewModel;
  budgetMs?: number;
  /** #334 第 5 项: also sync the web agent's search corpus (public_qa) for the Q&A of the window. */
  qa?: boolean;
  /**
   * #334 第 6 项: a report's source review (the bot's reviewReportSources). The run is not skipped as unchanged, the
   * review ignores the slot, and only the Q&A and standalone units whose messages all fall on report days from..to
   * (in `zone`) are sent to the model. Needs `review`.
   */
  reportWindow?: { from: string; to: string };
  log?: (event: string, data: Record<string, number | string | boolean>) => void;
}

export interface CloudReviewResult {
  status: 'not_configured' | 'locked' | 'unchanged' | 'built';
  review?: string;
  written?: number;
  deleted?: number;
  /** public_qa rows upserted or removed (with `qa`). */
  qa?: number;
}

const LEASE_MS = 14 * 60_000;
const IN_CHUNK = 90;
const BATCH_STATEMENTS = 50;
const DAY_MS = 86_400_000;
export const DEFAULT_WINDOW_DAYS = 7;
export const MAX_WINDOW_DAYS = 31;

// ---------------------------------------------------------------- raw rows

/** Parsed segment objects by full key. Keys are write-once (parts carry their checksum), so entries never go stale. */
const rawCache = new Map<string, SessionEntry[]>();
const rawIds = new WeakMap<SessionEntry, string>();
const RAW_CACHE_KEYS = 20_000;

/** Tests: start from an empty cache. */
export function clearRawCache(): void { rawCache.clear(); }
/** The message id of a row readObject returned. #334 第 7 项: the workspace writer (src/accounts/cloud-workspace.ts) reads the same segments. */
export const rawIdOf = (e: SessionEntry): string => rawIds.get(e)!;

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** The window: `days` store-calendar days ending today, plus the day before for pairing context. */
export function windowDays(now: number, days: number): { context: string; days: string[] } {
  const today = storeDayOf(new Date(now).toISOString());
  const list = Array.from({ length: days }, (_, i) => addDays(today, i - days + 1));
  return { context: addDays(list[0], -1), days: list };
}

export interface Listed { group: number; key: string; day: string; seq: number; sha256?: string }

/**
 * The segment objects of one group's days fromDay..toDay under `root`: the group's cloud prefix, or "" for the bot's own
 * archive (#922). A sealed day object and that day's parts are both listed: the parts are rows written after the seal.
 */
export async function listKeys(bucket: RawBucket, group: number, fromDay: string, toDay: string, root: string = cloudGroupPrefix(group)): Promise<Listed[]> {
  const prefix = `${root}sessions/`;
  // '~' sorts after '.' and '/', so this skips every key of the days before fromDay.
  const startAfter = `${prefix}${addDays(fromDay, -1)}~`;
  // R2 lists in lexicographic order. The same '~' ends the scan at the next day, so one day's list does not walk later parts (#887, #1001).
  const end = `${prefix}${toDay}/~`;
  const out: Listed[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, startAfter, ...(cursor ? { cursor } : {}) });
    cursor = page.truncated ? page.cursor : undefined;
    for (const { key } of page.objects) {
      if (key > end) { cursor = undefined; break; }
      const parsed = parseObjectKey(key.slice(root.length));
      if (!parsed || parsed.day < fromDay || parsed.day > toDay) continue;
      out.push(parsed.kind === 'part' ? { group, key, day: parsed.day, seq: parsed.seq, sha256: parsed.sha256 } : { group, key, day: parsed.day, seq: 0 });
    }
  } while (cursor);
  return out;
}

export async function readObject(bucket: RawBucket, item: Listed): Promise<SessionEntry[]> {
  const hit = rawCache.get(item.key);
  if (hit) return hit;
  const object = await bucket.get(item.key);
  if (!object) throw new Error('segment missing');
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (item.sha256 && await sha256Bytes(bytes) !== item.sha256) throw new Error('segment checksum');
  const rows: SessionEntry[] = [];
  for (const line of new TextDecoder().decode(bytes).split('\n')) {
    if (!line.trim()) continue;
    try { const row = JSON.parse(line); if (row && typeof row === 'object') rows.push(row); } catch { /* the bot's readers skip broken lines too */ }
  }
  for (const row of rows) rawIds.set(row, await messageIdAsync(row));
  if (rawCache.size >= RAW_CACHE_KEYS) rawCache.delete(rawCache.keys().next().value as string);
  rawCache.set(item.key, rows);
  return rows;
}

/**
 * #334 第 6 项: the raw group rows of `groups` on store days fromDay..toDay (the rows readDashboardEntries keeps), with
 * their message ids. The report generator reads them for coverage; nothing here is written anywhere.
 * #1172 第 2 步: from D1 when `d1` is given and every group is whole there, otherwise from R2.
 */
export async function readCloudRaw(bucket: RawBucket, groups: readonly number[], fromDay: string, toDay: string, d1?: D1Raw): Promise<{ entries: SessionEntry[]; idOf: (e: SessionEntry) => string }> {
  const stored = d1 && await d1RawStamp(d1, groups, fromDay, toDay) !== undefined ? await readD1Raw(d1, groups, fromDay, toDay) : undefined;
  if (stored) return { entries: stored, idOf: e => rawIds.get(e)! };
  const listed: Listed[] = [];
  for (const group of groups) listed.push(...await listGroupRaw(bucket, group, fromDay, toDay));
  return { entries: await readRaw(bucket, listed, groups), idOf: e => rawIds.get(e)! };
}

// ---------------------------------------------------------------- the same rows from D1 (#1172 第 2 步)

/** Where a reader may read D1 group_messages, and its name in the failure log line. */
export interface D1Raw {
  sql: SqlDb;
  reader: 'review' | 'report' | 'workspace' | 'daily_stats';
  log?: (event: string, data: Record<string, string>) => void;
}

const errorName = (error: unknown) => error instanceof Error && /^[A-Za-z0-9_-]{1,40}$/.test(error.name) ? error.name : 'Error';
const failed = (d1: D1Raw, error: unknown) => d1.log?.('group_messages_read_failed', { reader: d1.reader, name: errorName(error) });

/**
 * The stamp of `groups`' rows on store days fromDay..toDay in D1 (group:count:newest seq, group-messages.ts daysStamp),
 * which takes the place of the listed R2 keys in a run's fingerprint. Undefined, and the reader reads R2: a group is
 * not whole in D1 yet (its backfill is not complete), a visible row was cut at 20000 characters, or D1 or a table
 * failed (one `group_messages_read_failed` line with the reader and the error name; never ids or text).
 */
export async function d1RawStamp(d1: D1Raw, groups: readonly number[], fromDay: string, toDay: string): Promise<string | undefined> {
  try {
    const sorted = [...new Set(groups)].sort((a, b) => a - b);
    if (!await groupsComplete(d1.sql, sorted)) return undefined;
    const stamps: string[] = [];
    for (const group of sorted) {
      const stamp = await daysStamp(d1.sql, group, fromDay, toDay);
      if (stamp.cut) return undefined;
      stamps.push(`${group}:${stamp.n}:${stamp.last}`);
    }
    return stamps.join(',');
  } catch (error) {
    failed(d1, error);
    return undefined;
  }
}

/**
 * `groups`' rows on store days fromDay..toDay from D1, after d1RawStamp said they are whole there; their ids are
 * registered for rawIdOf. Default: the rows readRaw keeps (no private-knowledge, audit-only or JEV row; group-messages.ts
 * VISIBLE is readRaw's filter), by time, a group's rows in insert order where times are equal, as readRaw sorts the
 * segment order. `flagged`: every row, by group, then time and insert order, as readObjects returns the segments (the
 * workspace's read). Undefined (read R2 instead): a row was cut at 20000 characters, or D1 failed.
 */
export async function readD1Raw(d1: D1Raw, groups: readonly number[], fromDay: string, toDay: string, opts: { flagged?: boolean } = {}): Promise<SessionEntry[] | undefined> {
  try {
    const out: SessionEntry[] = [];
    for (const group of [...new Set(groups)].sort((a, b) => a - b)) {
      const rows = await daysRows(d1.sql, group, fromDay, toDay, opts);
      if (!rows) return undefined;
      for (const { id, entry } of rows) { rawIds.set(entry, id); out.push(entry); }
    }
    return opts.flagged ? out : out.sort((a, b) => a.t.localeCompare(b.t));
  } catch (error) {
    failed(d1, error);
    return undefined;
  }
}

/**
 * #922: one group's rows from the bot's own archive in the same bucket (`sessions/`, the bot's R2 session log), with the
 * same filters. The archive holds every chat of the bot; only group rows of `group` are kept.
 */
export async function readBotArchiveRaw(bucket: RawBucket, group: number, fromDay: string, toDay: string): Promise<SessionEntry[]> {
  return readRaw(bucket, await listKeys(bucket, group, fromDay, toDay, ""), [group]);
}

/**
 * #922: history day objects. A cloud group's day has one part object per message, too many to read 30 days of on every
 * history_search; src/group-agent/seal-days.ts joins a finished day's parts 1..N into `cloud-groups/<g>/history/<day>/upto-<N>.jsonl`.
 * Readers take the highest N of a day and the parts after it (listGroupRaw: #1001 moved the review, the reports, the
 * workspace and the daily rollup onto it too). Write-once like the parts.
 */
export const historyDayKey = (group: number, day: string, upto: number) => `${cloudGroupPrefix(group)}history/${day}/upto-${upto}.jsonl`;
const HISTORY_KEY = /history\/(\d{4}-\d{2}-\d{2})\/upto-([1-9]\d*)\.jsonl$/;

/** The highest sealed sequence of each day fromDay..toDay. */
export async function listHistoryDays(bucket: RawBucket, group: number, fromDay: string, toDay: string): Promise<Map<string, { key: string; upto: number }>> {
  const prefix = `${cloudGroupPrefix(group)}history/`;
  const startAfter = `${prefix}${addDays(fromDay, -1)}~`;
  const end = `${prefix}${toDay}/~`;
  const out = new Map<string, { key: string; upto: number }>();
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, startAfter, ...(cursor ? { cursor } : {}) });
    cursor = page.truncated ? page.cursor : undefined;
    for (const { key } of page.objects) {
      if (key > end) { cursor = undefined; break; }
      const match = HISTORY_KEY.exec(key);
      if (!match || !key.startsWith(prefix) || match[1] < fromDay || match[1] > toDay) continue;
      const upto = Number(match[2]);
      if (upto > (out.get(match[1])?.upto ?? 0)) out.set(match[1], { key, upto });
    }
  } while (cursor);
  return out;
}

/**
 * The objects that hold one cloud group's rows fromDay..toDay: each sealed day's history object (the day's parts 1..N
 * joined in order, seal-days.ts) plus the parts after N, and every part of the days not sealed yet. The rows are the
 * same as reading every part; the reads are one per sealed day instead of one per message.
 * #1001: the review job, the report steps and the workspace writer read through this too (they read every part
 * before, thousands of R2 reads per run, which kept the minute review job and the report's collect step running for
 * many minutes).
 */
export async function listGroupRaw(bucket: RawBucket, group: number, fromDay: string, toDay: string): Promise<Listed[]> {
  const sealed = await listHistoryDays(bucket, group, fromDay, toDay);
  const parts = (await listKeys(bucket, group, fromDay, toDay)).filter(item => item.seq > (sealed.get(item.day)?.upto ?? 0) || item.seq === 0);
  const days: Listed[] = [...sealed].map(([day, { key }]) => ({ group, key, day, seq: 0 }));
  return [...days, ...parts];
}

/** A cloud group's rows fromDay..toDay for history_search: each day's history object plus the parts after it. */
export async function readGroupHistoryRaw(bucket: RawBucket, group: number, fromDay: string, toDay: string): Promise<SessionEntry[]> {
  return readRaw(bucket, await listGroupRaw(bucket, group, fromDay, toDay), [group]);
}

/**
 * Objects read at once (#1001). Each part is one R2 read of about 0.1–0.2 s; one after another, a cold run over the
 * days since the cutover took past the Cron's 15 minutes. Six is a Worker invocation's simultaneous connections.
 */
export const RAW_READ_BATCH = 6;

/** The parsed rows of `ordered`, in that order, RAW_READ_BATCH objects at a time. */
export async function readObjects(bucket: RawBucket, ordered: readonly Listed[]): Promise<SessionEntry[][]> {
  const out: SessionEntry[][] = [];
  for (let i = 0; i < ordered.length; i += RAW_READ_BATCH) out.push(...await Promise.all(ordered.slice(i, i + RAW_READ_BATCH).map(item => readObject(bucket, item))));
  return out;
}

/** The rows readDashboardEntries (sources.ts) keeps, in segment order then by time. */
async function readRaw(bucket: RawBucket, listed: Listed[], groups: readonly number[]): Promise<SessionEntry[]> {
  const ordered = [...listed].sort((a, b) => a.group - b.group || a.day.localeCompare(b.day) || a.seq - b.seq);
  const out: SessionEntry[] = [];
  for (const rows of await readObjects(bucket, ordered)) {
    for (const e of rows) {
      if (jevDerived(e) || auditOnlyRow(e) || e.privateKnowledge || e.kind !== 'group' || !groups.includes(Number(e.groupId))) continue;
      out.push(e);
    }
  }
  return out.sort((a, b) => a.t.localeCompare(b.t));
}

// ---------------------------------------------------------------- D1 reads

async function inChunks<T>(ids: readonly string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += IN_CHUNK) out.push(...await read(unique.slice(i, i + IN_CHUNK)));
  return out;
}
const marks = (n: number) => Array(n).fill('?').join(', ');

export const SQL = {
  meta: "SELECT key, value FROM kv_state WHERE namespace = 'dashboard_review' AND key = ?",
  setMeta: "INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('dashboard_review', ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  owner: "INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('dashboard_review', 'owner', 'cloud', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT(namespace, key) DO NOTHING",
  lease: `INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at)
    VALUES ('dashboard_review', ?, ?, NULL, ?)
    ON CONFLICT(job_name) DO UPDATE SET owner = excluded.owner, lease_until = excluded.lease_until, updated_at = excluded.updated_at
    WHERE job_leases.lease_until <= ?`,
  unlease: "DELETE FROM job_leases WHERE job_name = 'dashboard_review' AND owner = ?",
  messages: 'SELECT id, t, role, speaker, text, group_id FROM dashboard_messages WHERE t >= ? AND t < ? ORDER BY t',
  knowledgeOf: (n: number) => `SELECT DISTINCT item_id FROM dashboard_knowledge_sources WHERE message_id IN (${marks(n)})`,
  knowledge: (n: number) => `SELECT id, created_at, kind, topic, summary, confidence, source_refs FROM dashboard_knowledge_items WHERE id IN (${marks(n)})`,
  overrides: (n: number) => `SELECT id, approved, source FROM review_overrides WHERE kind = ? AND id IN (${marks(n)})`,
  decisions: (n: number) => `SELECT hash, unit_id, policy, decision, reason, provider, model, at, invalid_attempts, last_failed_at, quarantined_at FROM dashboard_review_decisions WHERE hash IN (${marks(n)})`,
  putDecision: `INSERT INTO dashboard_review_decisions (hash, unit_id, policy, decision, reason, provider, model, at, invalid_attempts, last_failed_at, quarantined_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL)
    ON CONFLICT(hash) DO UPDATE SET unit_id = excluded.unit_id, policy = excluded.policy, decision = excluded.decision, reason = excluded.reason, provider = excluded.provider, model = excluded.model, at = excluded.at, invalid_attempts = 0, last_failed_at = NULL, quarantined_at = NULL`,
  putFailure: `INSERT INTO dashboard_review_decisions (hash, unit_id, policy, invalid_attempts, last_failed_at, quarantined_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(hash) DO UPDATE SET unit_id = excluded.unit_id, policy = excluded.policy, invalid_attempts = excluded.invalid_attempts, last_failed_at = excluded.last_failed_at, quarantined_at = excluded.quarantined_at`,
  clearFailureDecision: 'UPDATE dashboard_review_decisions SET invalid_attempts = 0, last_failed_at = NULL, quarantined_at = NULL WHERE hash = ? AND decision IS NOT NULL',
  clearFailureRow: 'DELETE FROM dashboard_review_decisions WHERE hash = ? AND decision IS NULL',
  audit: 'INSERT INTO review_audit (at, action, unit_id, detail, line_hash) VALUES (?, ?, ?, ?, ?) ON CONFLICT(line_hash) WHERE line_hash IS NOT NULL DO NOTHING',
  // 0013 rows of the window, by primary key.
  readMessages: (n: number) => `SELECT id, t, role, speaker, text FROM public_messages WHERE id IN (${marks(n)})`,
  readTurns: (n: number) => `SELECT question_id, answer_id, linked_by, context_ids FROM public_turns WHERE question_id IN (${marks(n)})`,
  readCandidates: (n: number) => `SELECT id, payload, approved FROM review_candidates WHERE kind = ? AND id IN (${marks(n)})`,
  readKnowledge: (n: number) => `SELECT id, created_at, kind, topic, summary, confidence, source_ids FROM public_knowledge WHERE id IN (${marks(n)})`,
  putMessage: 'INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET t = excluded.t, role = excluded.role, speaker = excluded.speaker, text = excluded.text',
  putTurn: 'INSERT INTO public_turns (question_id, answer_id, linked_by, context_ids) VALUES (?, ?, ?, ?) ON CONFLICT(question_id) DO UPDATE SET answer_id = excluded.answer_id, linked_by = excluded.linked_by, context_ids = excluded.context_ids',
  putCandidate: 'INSERT INTO review_candidates (kind, id, payload, approved) VALUES (?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET payload = excluded.payload, approved = excluded.approved',
  putKnowledge: 'INSERT INTO public_knowledge (id, created_at, kind, topic, summary, confidence, source_ids) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET created_at = excluded.created_at, kind = excluded.kind, topic = excluded.topic, summary = excluded.summary, confidence = excluded.confidence, source_ids = excluded.source_ids',
  dropMessage: 'DELETE FROM public_messages WHERE id = ?',
  dropTurn: 'DELETE FROM public_turns WHERE question_id = ?',
  dropCandidate: 'DELETE FROM review_candidates WHERE kind = ? AND id = ?',
  dropKnowledge: 'DELETE FROM public_knowledge WHERE id = ?',
  // #334 第 5 项 / #1775 4A: the web agent's search corpus (0006) and Q&A short codes on dashboard_messages(id, qa_code).
  readQa: (n: number) => `SELECT id, question, answer, asked_on, url, visitor FROM public_qa WHERE id IN (${marks(n)})`,
  readCodes: (n: number) => `SELECT id, qa_code FROM dashboard_messages WHERE id IN (${marks(n)}) AND qa_code IS NOT NULL`,
  tryCode: 'UPDATE dashboard_messages SET qa_code = ? WHERE id = ? AND qa_code IS NULL',
  codeOf: 'SELECT qa_code FROM dashboard_messages WHERE id = ?',
  // Another public question whose id starts with this candidate. Primary-key range, one row (#1688).
  otherTurn: 'SELECT question_id AS id FROM public_turns WHERE question_id >= ? AND question_id < ? AND question_id != ? LIMIT 1',
  otherQa: 'SELECT id FROM public_qa WHERE id >= ? AND id < ? AND id != ? LIMIT 1',
  putQa: 'INSERT INTO public_qa (id, question, answer, asked_on, url, visitor) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET question = excluded.question, answer = excluded.answer, asked_on = excluded.asked_on, url = excluded.url, visitor = excluded.visitor',
  dropQaFts: 'DELETE FROM public_qa_fts WHERE qa_id = ?',
  putQaFts: 'INSERT INTO public_qa_fts (qa_id, body) VALUES (?, ?)',
  dropQa: 'DELETE FROM public_qa WHERE id = ?',
} as const;

export async function acquireReviewLease(sql: SqlDb, now: number, ttlMs = LEASE_MS): Promise<string | null> {
  const owner = crypto.randomUUID();
  const got = await sql.prepare(SQL.lease).bind(owner, now + ttlMs, new Date(now).toISOString(), now).run();
  return got.changes === 1 ? owner : null;
}

export async function releaseReviewLease(sql: SqlDb, owner: string): Promise<void> {
  await sql.prepare(SQL.unlease).bind(owner).run();
}

async function meta(sql: SqlDb, key: string): Promise<string | undefined> {
  const row = await sql.prepare(SQL.meta).bind(key).first<{ value: string }>();
  return row ? String(row.value) : undefined;
}

// ---------------------------------------------------------------- review store

/** The D1 review store. The job's lease covers the run, so acquire is a formality here. */
export function d1ReviewStore(sql: SqlDb): ReviewStore {
  return {
    async acquire() { return 'job-lease'; },
    async release() {},
    async load() {
      let saved: Partial<ReviewState> = {};
      try { saved = JSON.parse(await meta(sql, 'review_state') ?? '{}'); } catch { saved = {}; }
      const cursor = Number.isSafeInteger(saved.cursor) ? saved.cursor! : 0;
      return { ...saved, cursor, decisions: {}, failures: {} } as ReviewState;
    },
    async loadUnits(state, hashes) {
      for (const row of await inChunks(hashes, chunk => sql.prepare(SQL.decisions(chunk.length)).bind(...chunk).all<Record<string, string | number | null>>())) {
        const hash = String(row.hash);
        if (row.decision !== null && row.decision !== undefined) {
          state.decisions[hash] = { id: String(row.unit_id), hash, policy: String(row.policy), decision: row.decision as Decision['decision'], reason: String(row.reason ?? ''), provider: String(row.provider ?? ''), model: String(row.model ?? ''), at: String(row.at ?? '') };
        }
        if (row.last_failed_at !== null && row.last_failed_at !== undefined) {
          (state.failures ??= {})[hash] = { id: String(row.unit_id), hash, policy: String(row.policy), invalidAttempts: Number(row.invalid_attempts), lastFailedAt: String(row.last_failed_at), ...(row.quarantined_at ? { quarantinedAt: String(row.quarantined_at) } : {}) };
        }
      }
    },
    async save(state, changes: ReviewChanges) {
      const { decisions: _d, failures: _f, ...rest } = state;
      const statements: SqlStatement[] = [sql.prepare(SQL.setMeta).bind('review_state', JSON.stringify(rest))];
      for (const d of changes.decisions) statements.push(sql.prepare(SQL.putDecision).bind(d.hash, d.id, d.policy, d.decision, d.reason, d.provider, d.model, d.at));
      for (const f of changes.failures) statements.push(sql.prepare(SQL.putFailure).bind(f.hash, f.id, f.policy, f.invalidAttempts, f.lastFailedAt, f.quarantinedAt ?? null));
      for (const hash of changes.clearedFailures) {
        statements.push(sql.prepare(SQL.clearFailureDecision).bind(hash));
        statements.push(sql.prepare(SQL.clearFailureRow).bind(hash));
      }
      for (let i = 0; i < statements.length; i += BATCH_STATEMENTS) await sql.batch(statements.slice(i, i + BATCH_STATEMENTS));
    },
    async audit(record) {
      const text = JSON.stringify(record);
      const row = reviewAuditFromRecord(record, 0)!;
      await sql.prepare(SQL.audit).bind(row.at, row.action, row.unitId, row.detail, await sha256Hex(text)).run();
    },
  };
}

// ---------------------------------------------------------------- the search corpus (#334 第 5 项)

/** Short code candidates, with crypto.subtle: prefixes first, then hashed codes. */
async function qaCodeCandidates(messageId: string): Promise<string[]> {
  const out: string[] = [];
  for (let n = 8; n <= 23; n++) out.push(messageId.slice(0, n));
  for (let n = 1; n <= 64; n++) out.push((await sha256Hex(`${messageId}:${n}`)).slice(0, 8));
  return out;
}

const HEX_QUESTION = /^[0-9a-f]{24}$/;

/** True when some other public question id, already stored, starts with `code`. */
async function anotherQuestionHasPrefix(sql: SqlDb, code: string, messageId: string): Promise<boolean> {
  const upper = hexPrefixUpper(code);
  if (!upper) return true;
  const blocks = (row: { id: string } | null | undefined) => {
    const id = String(row?.id ?? '').toLowerCase();
    return HEX_QUESTION.test(id) && id !== messageId && id.startsWith(code);
  };
  const [turn, qa] = await Promise.all([
    sql.prepare(SQL.otherTurn).bind(code, upper, messageId).first<{ id: string }>(),
    sql.prepare(SQL.otherQa).bind(code, upper, messageId).first<{ id: string }>(),
  ]);
  return blocks(turn) || blocks(qa);
}

/**
 * The stored short code of each id. An id that already has a row keeps it.
 * A missing id takes the first candidate that is not used and is not a prefix of another
 * question in this batch or already in public_turns / public_qa (#1688).
 */
export async function qaCodes(sql: SqlDb, ids: readonly string[]): Promise<Map<string, string>> {
  const codes = new Map((await inChunks(ids, chunk => sql.prepare(SQL.readCodes(chunk.length)).bind(...chunk).all<{ id: string; qa_code: string }>())).map(r => [String(r.id), String(r.qa_code)]));
  const pending = [...new Set(ids.filter(id => HEX_QUESTION.test(id) && !codes.has(id)))].sort();
  const counts = questionPrefixCounts([...pending, ...codes.keys()]);
  const used = new Set(codes.values());
  for (const id of pending) {
    const candidates = await qaCodeCandidates(id);
    for (;;) {
      const code = pickQaCode(id, candidates, used, counts);
      if (!code) break;
      if (await anotherQuestionHasPrefix(sql, code, id)) { used.add(code); continue; }
      try {
        const res = await sql.prepare(SQL.tryCode).bind(code, id).run();
        if (res.changes === 1) { codes.set(id, code); used.add(code); break; }
      } catch (err) {
        if (!/UNIQUE|constraint/i.test(String(err))) throw err;
      }
      const row = await sql.prepare(SQL.codeOf).bind(id).first<{ qa_code: string | null }>();
      if (!row) break;
      if (row.qa_code) { codes.set(id, String(row.qa_code)); used.add(String(row.qa_code)); break; }
      used.add(code);
    }
  }
  return codes;
}

/**
 * Statement groups that bring public_qa to `conversations` for the ids in `own` (the window's scope and orphans):
 * a changed row is upserted with its trigram row rebuilt; a row no longer wanted is removed with its trigram row.
 * Each group is one id and must go in one batch.
 */
async function corpusGroups(sql: SqlDb, conversations: readonly Conversation[], own: readonly string[]): Promise<SqlStatement[][]> {
  const qa = conversations.filter((c): c is Extract<Conversation, { kind: 'qa' }> => c.kind === 'qa');
  const [codes, maps] = await Promise.all([qaCodes(sql, qa.map(c => c.id)), qa.length ? readNicknameMaps(sql) : null]);
  const want = new Map<string, CorpusRow>();
  for (const c of qa) {
    const code = codes.get(c.id);
    // #1574: the public page's slug (pseudonymized question), from the nickname tables the Worker's public routes read.
    const row = corpusRowOf(c, code && maps ? qaSitePath(c.id, code, c.question.text, maps) : null);
    if (row) want.set(row.id, row);
  }
  const have = new Map((await inChunks(own, chunk => sql.prepare(SQL.readQa(chunk.length)).bind(...chunk).all<Row>()))
    .map(r => [String(r.id), canonical({ id: String(r.id), question: String(r.question), answer: String(r.answer), asked_on: String(r.asked_on), url: r.url === null ? null : String(r.url), visitor: Number(r.visitor) as 0 | 1 })]));
  const groups: SqlStatement[][] = [];
  for (const row of want.values()) {
    if (have.get(row.id) === canonical(row)) continue;
    groups.push([
      sql.prepare(SQL.putQa).bind(row.id, row.question, row.answer, row.asked_on, row.url, row.visitor),
      sql.prepare(SQL.dropQaFts).bind(row.id),
      sql.prepare(SQL.putQaFts).bind(row.id, ftsBody(row)),
    ]);
  }
  for (const id of have.keys()) if (!want.has(id)) groups.push([sql.prepare(SQL.dropQaFts).bind(id), sql.prepare(SQL.dropQa).bind(id)]);
  return groups;
}

// ---------------------------------------------------------------- the job

type Row = Record<string, SqlValue>;
interface Desired { key: string; values: SqlValue[] }

function knowledgeFrom(row: Record<string, string>): KnowledgeItem | undefined {
  try {
    const refs = JSON.parse(row.source_refs);
    if (!Array.isArray(refs)) return undefined;
    return { id: row.id, createdAt: row.created_at, kind: row.kind as KnowledgeItem['kind'], topic: row.topic, summary: row.summary, confidence: row.confidence as KnowledgeItem['confidence'], sourceRefs: refs };
  } catch { return undefined; }
}

/** Upserts for rows whose values differ from `existing`, deletes for existing keys not desired. */
function diff(desired: Desired[], existing: Map<string, SqlValue[]>): { upsert: Desired[]; drop: string[] } {
  const want = new Map(desired.map(d => [d.key, d]));
  const upsert = desired.filter(d => JSON.stringify(existing.get(d.key)) !== JSON.stringify(d.values));
  const drop = [...existing.keys()].filter(key => !want.has(key));
  return { upsert, drop };
}

export async function runCloudReview(opts: CloudReviewOptions): Promise<CloudReviewResult> {
  const { sql, bucket } = opts;
  const groups = [...new Set(opts.groups)].sort((a, b) => a - b);
  if (!groups.length) return { status: 'not_configured' };
  const now = opts.now?.() ?? Date.now();
  const days = Math.min(MAX_WINDOW_DAYS, Math.max(1, Math.floor(opts.days || DEFAULT_WINDOW_DAYS)));
  const lease = await acquireReviewLease(sql, now, LEASE_MS);
  if (!lease) return { status: 'locked' };
  try {
    // From the first run on, the origin's projection copy no longer writes the cloud-owned tables.
    await sql.prepare(SQL.owner).run();
    const window = windowDays(now, days);
    const today = window.days[window.days.length - 1];
    // #1172 第 2 步: D1 when every group is whole there (its stamp replaces the listed keys), otherwise R2 as before.
    const d1: D1Raw = { sql, reader: 'review', ...(opts.log ? { log: opts.log } : {}) };
    const stamp = await d1RawStamp(d1, groups, window.context, today);
    const list = async () => { const out: Listed[] = []; for (const group of groups) out.push(...await listGroupRaw(bucket, group, window.context, today)); return out; };
    const listed: Listed[] = stamp === undefined ? await list() : [];
    const revision = await meta(sql, 'revision') ?? '';
    const slot = scheduleSlot(new Date(now), opts.zone);
    const fingerprint = await sha256Hex(JSON.stringify({ policy: POLICY, groups, window, revision, slot, review: !!opts.review, ...(opts.qa ? { qa: true } : {}), ...(stamp !== undefined ? { d1: stamp } : {}), keys: listed.map(l => l.key).sort() }));
    let previous: { fingerprint?: string; retry?: boolean } = {};
    try { previous = JSON.parse(await meta(sql, 'projection') ?? '{}'); } catch { previous = {}; }
    if (!opts.reportWindow && previous.fingerprint === fingerprint && !previous.retry) return { status: 'unchanged' };

    const fromD1 = stamp !== undefined ? await readD1Raw(d1, groups, window.context, today) : undefined;
    const raw = fromD1 ?? await readRaw(bucket, stamp !== undefined ? await list() : listed, groups);
    const idOf = rawIdOf;
    const readDays = new Set([window.context, ...window.days]);
    const writeDays = new Set(window.days);
    const lower = new Date(Date.parse(`${window.context}T00:00:00Z`) - DAY_MS).toISOString();
    const upper = new Date(now + DAY_MS).toISOString();
    const stored: DashMessage[] = (await sql.prepare(SQL.messages).bind(lower, upper).all<Row>())
      .map(r => ({ id: String(r.id), t: String(r.t), role: r.role as DashMessage['role'], speaker: String(r.speaker), text: String(r.text), ...(r.group_id === null ? {} : { groupId: Number(r.group_id) }) }))
      .filter(m => readDays.has(storeDayOf(m.t)) && groups.includes(Number(m.groupId)));
    // Only messages the cloud has raw rows for.
    const rawIdSet = new Set(raw.map(idOf));
    const messages = stored;
    const scopeIds = messages.filter(m => writeDays.has(storeDayOf(m.t)) && rawIdSet.has(m.id)).map(m => m.id);
    const itemIds = (await inChunks(scopeIds, chunk => sql.prepare(SQL.knowledgeOf(chunk.length)).bind(...chunk).all<{ item_id: string }>())).map(r => r.item_id);
    const knowledge = (await inChunks(itemIds, chunk => sql.prepare(SQL.knowledge(chunk.length)).bind(...chunk).all<Record<string, string>>()))
      .map(knowledgeFrom).filter((k): k is KnowledgeItem => !!k)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const messageIds = messages.map(m => m.id), knowledgeIds = knowledge.map(k => k.id);
    const human: PublicApprovals = { version: 1, messageIds: [], knowledgeIds: [] };
    const overrides: Record<string, boolean> = {};
    const messageSet = new Set<string>();
    const knowledgeSet = new Set<string>();
    for (const [kind, ids] of [['message', messageIds], ['knowledge', knowledgeIds]] as const) {
      for (const r of await inChunks(ids, chunk => sql.prepare(SQL.overrides(chunk.length)).bind(kind, ...chunk).all<{ id: string; approved: number; source: string }>())) {
        const ok = Number(r.approved) === 1;
        if (ok) {
          if (kind === 'message') messageSet.add(r.id);
          else knowledgeSet.add(r.id);
        }
        overrides[`${kind}:${r.id}`] = ok;
      }
    }
    human.messageIds = [...messageSet];
    human.knowledgeIds = [...knowledgeSet];

    // public-service.ts publicBundle: candidates without hidden items, review, merged approvals, curated snapshot.
    const all: PublicApprovals = { version: 1, messageIds, knowledgeIds };
    const shown = (kind: string, id: string) => overrides[`${kind}:${id}`] !== false;
    const candidates = curateSnapshotWith(idOf, projectPublicWith(idOf, messages.filter(m => shown('message', m.id)), knowledge.filter(k => shown('knowledge', k.id)), raw, groups, all), raw, groups).snapshot;
    const units = sourceUnitsWith(idOf, candidates, raw, groups);
    const store = d1ReviewStore(sql);
    let reviewStatus: string | undefined;
    if (opts.review) {
      const report = opts.reportWindow;
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: opts.zone });
      const inReport = (u: ReviewUnit) => !!report && (u.kind === 'qa' || u.kind === 'standalone') && u.messages.every(m => { const d = day.format(new Date(m.t)); return d >= report.from && d <= report.to; });
      const result = await runReviewWith(store, { enabled: true, units: () => report ? units.filter(inReport) : [...units], hash: reviewHashAsync, generate: opts.review.generate, model: opts.review.model, ...(report ? {} : { slot }), budgetMs: opts.budgetMs ?? 300_000 });
      reviewStatus = result.status;
    }
    const hashes = new Map<ReviewUnit, string>();
    for (const unit of units) hashes.set(unit, await reviewHashAsync(unit));
    const state = await store.load();
    await store.loadUnits(state, [...hashes.values()]);
    const approvals = mergeApprovals(units, u => hashes.get(u)!, hash => state.decisions[hash], overrides, human);
    const data = curateSnapshotWith(idOf, projectPublicWith(idOf, messages, knowledge, raw, groups, approvals), raw, groups).snapshot;
    const conversations = buildConversationsWith(idOf, data.messages, raw, groups);
    // publicReviewCandidates(true): hidden items stay visible to the admin queue.
    const queue = curateSnapshotWith(idOf, projectPublicWith(idOf, messages, knowledge, raw, groups, all), raw, groups).snapshot;
    const pending = opts.review ? units.filter(u => !state.decisions[hashes.get(u)!]).length : 0;

    // Desired rows of the window, keyed like the tables.
    const inWindow = (t: string) => writeDays.has(storeDayOf(t));
    const scope = new Set(scopeIds);
    const items = new Set(knowledgeIds);
    const approvedMessages = new Set(approvals.messageIds), approvedKnowledge = new Set(approvals.knowledgeIds);
    const publicMessages = data.messages.filter(m => inWindow(m.t));
    const want = {
      messages: publicMessages.map(m => ({ key: m.id, values: [m.id, m.t, m.role, m.speaker, m.text] })),
      turns: conversations.flatMap(c => c.kind === 'qa' && scope.has(c.question.id) ? [{ key: c.question.id, values: [c.question.id, c.answer.id, c.linkedBy, JSON.stringify((c.context ?? []).map(m => m.id))] }] : []),
      messageQueue: queue.messages.filter(m => inWindow(m.t)).map(m => ({ key: m.id, values: [m.id, JSON.stringify({ id: m.id, t: m.t, role: m.role, speaker: m.speaker, text: m.text }), approvedMessages.has(m.id) ? 1 : 0] })),
      knowledgeQueue: queue.knowledge.map(k => ({ key: k.id, values: [k.id, JSON.stringify({ id: k.id, createdAt: k.createdAt, kind: k.kind, topic: k.topic, summary: k.summary, confidence: k.confidence, sourceIds: [...new Set(k.sourceIds)] }), approvedKnowledge.has(k.id) ? 1 : 0] })),
      knowledge: data.knowledge.map(k => ({ key: k.id, values: [k.id, k.createdAt, k.kind, k.topic, k.summary, k.confidence, JSON.stringify([...new Set(k.sourceIds)])] })),
    };
    const read = async (query: (n: number) => string, ids: readonly string[], key: string, columns: string[], kind?: string) => new Map(
      (await inChunks(ids, chunk => sql.prepare(query(chunk.length)).bind(...(kind ? [kind] : []), ...chunk).all<Row>()))
        .map(r => [String(r[key]), columns.map(c => r[c] ?? null)] as const));
    const ownIds = [...scopeIds];
    const have = {
      messages: await read(SQL.readMessages, ownIds, 'id', ['id', 't', 'role', 'speaker', 'text']),
      turns: await read(SQL.readTurns, ownIds, 'question_id', ['question_id', 'answer_id', 'linked_by', 'context_ids']),
      messageQueue: await read(SQL.readCandidates, ownIds, 'id', ['id', 'payload', 'approved'], 'message'),
      knowledgeQueue: await read(SQL.readCandidates, [...items], 'id', ['id', 'payload', 'approved'], 'knowledge'),
      knowledge: await read(SQL.readKnowledge, [...items], 'id', ['id', 'created_at', 'kind', 'topic', 'summary', 'confidence', 'source_ids']),
    };
    const statements: SqlStatement[] = [];
    let written = 0, deleted = 0;
    const apply = (name: keyof typeof want, put: string, drop: string, kind?: string) => {
      const { upsert, drop: gone } = diff(want[name], have[name]);
      for (const row of upsert) statements.push(sql.prepare(put).bind(...(kind ? [kind] : []), ...row.values));
      for (const key of gone) statements.push(sql.prepare(drop).bind(...(kind ? [kind] : []), key));
      written += upsert.length; deleted += gone.length;
    };
    apply('messages', SQL.putMessage, SQL.dropMessage);
    apply('turns', SQL.putTurn, SQL.dropTurn);
    apply('knowledge', SQL.putKnowledge, SQL.dropKnowledge);
    apply('messageQueue', SQL.putCandidate, SQL.dropCandidate, 'message');
    apply('knowledgeQueue', SQL.putCandidate, SQL.dropCandidate, 'knowledge');
    for (let i = 0; i < statements.length; i += BATCH_STATEMENTS) await sql.batch(statements.slice(i, i + BATCH_STATEMENTS));
    let qa = 0;
    if (opts.qa) {
      const groups = await corpusGroups(sql, conversations.filter(c => c.kind === 'qa' && scope.has(c.question.id)), ownIds);
      let batch: SqlStatement[] = [];
      for (const group of groups) {
        if (batch.length && batch.length + group.length > BATCH_STATEMENTS) { await sql.batch(batch); batch = []; }
        batch.push(...group);
      }
      if (batch.length) await sql.batch(batch);
      qa = groups.length;
    }
    const retry = !!opts.review && reviewStatus !== 'ok' && reviewStatus !== 'cached_slot' && pending > 0;
    const atIso = new Date(now).toISOString();
    const finishStatements: SqlStatement[] = [sql.prepare(SQL.setMeta).bind('projection', JSON.stringify({ fingerprint, retry, at: atIso }))];
    if (written > 0 || deleted > 0 || qa > 0) finishStatements.push(bumpProjectionRevision(sql, 'messages', atIso));
    await sql.batch(finishStatements);
    opts.log?.('cloud_review', { raw: raw.length, source: fromD1 ? 'd1' : 'r2', units: units.length, pending, written, deleted, ...(opts.qa ? { qa } : {}), ...(reviewStatus ? { review: reviewStatus } : {}) });
    return { status: 'built', written, deleted, ...(opts.qa ? { qa } : {}), ...(reviewStatus ? { review: reviewStatus } : {}) };
  } finally {
    await releaseReviewLease(sql, lease);
  }
}
