/**
 * #334 第 3 项: knowledge extraction for the cloud groups, on the group Worker's Cron Trigger
 * (src/group-agent/content-jobs.ts). Same rules as the bot's knowledge.ts (knowledge-core.ts), read from and written
 * to D1 instead of data/dashboard:
 *
 * - Input: dashboard_messages (0014) of the given groups after the cursor. Desensitized text and 群友N speakers only;
 *   no raw row is read, so this job does not touch R2.
 * - Output: dashboard_knowledge_items and dashboard_knowledge_sources (0015), dedupe keys in dashboard_knowledge_keys
 *   (0016). Nothing here is public: the cloud review job (cloud-projection.ts) reviews the items with their source
 *   messages, and only approved ones reach public_knowledge. A batch that adds items changes the review revision.
 * - State: the bot's knowledge/state.json format in dashboard_review_meta 'knowledge_state', so the first run goes on
 *   from where the bot's copy (scripts/dashboard-review-d1.ts) left it. Without that row the job starts at the current
 *   time and extracts nothing older: the bot's items for those messages are already in the copy.
 * - One run at a time (cloud_content_meta lease). Errors are stored and logged as codes, never model text.
 *
 * No Node or config imports: the Worker bundles this file.
 */
import type { SqlDb, SqlStatement, SqlValue } from '../db/sql.js';
import type { DashMessage } from './store-types.js';
import { KNOWLEDGE_BATCH, KNOWLEDGE_SYSTEM, KNOWLEDGE_TIMEOUT_MS, dedupeMaterial, knowledgeBackoffMinutes, knowledgePrompt, parseKnowledgeReply, type KnowledgeCandidate } from './knowledge-core.js';
import { sha256Hex } from './review-core.js';

export type ContentGenerate = (system: string, prompt: string, timeout: number) => Promise<string>;

export interface CloudKnowledgeOptions {
  sql: SqlDb;
  groups: readonly number[];
  generate: ContentGenerate;
  now?: () => number;
  batchSize?: number;
  /** Batches per run; each is one model call. */
  maxBatches?: number;
  /** No new batch starts after this many milliseconds. */
  budgetMs?: number;
  /** The admin's run-now button (#851): skip the failure backoff, like the bot's manual run. The lease still applies. */
  force?: boolean;
}

export interface CloudKnowledgeResult {
  status: 'not_configured' | 'locked' | 'started' | 'backoff_pending' | 'no_new_messages' | 'ok' | 'error';
  reason?: string;
  added: number;
  scanned: number;
  batches: number;
}

interface KnowledgeState { cursorTime: string; lastRunAt?: string; lastError?: string; consecutiveFailures: number; nextRetryAt?: string }

const LEASE_MS = 14 * 60_000;
const IN_CHUNK = 90;
const KEY_PAGE = 200;
const BATCH_STATEMENTS = 50;
export const KNOWLEDGE_MAX_BATCHES = 4;
const marks = (n: number) => Array(n).fill('?').join(', ');

const leaseName = (key: string) => (key === 'knowledge_lease' ? 'cloud_knowledge' : key === 'entries_lease' ? 'cloud_entries' : key);

export const LEASE_SQL = {
  lease: `INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at)
    VALUES (?, ?, ?, NULL, ?)
    ON CONFLICT(job_name) DO UPDATE SET owner = excluded.owner, lease_until = excluded.lease_until, updated_at = excluded.updated_at
    WHERE job_leases.lease_until <= ?`,
  unlease: 'DELETE FROM job_leases WHERE job_name = ? AND owner = ?',
  get: "SELECT value FROM kv_state WHERE namespace = 'cloud_content' AND key = ?",
  set: "INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('cloud_content', ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
} as const;

export const KNOWLEDGE_SQL = {
  meta: "SELECT value FROM kv_state WHERE namespace = 'dashboard_review' AND key = ?",
  setMeta: "INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('dashboard_review', ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  pending: (n: number) => `SELECT id, t, role, speaker, text, group_id FROM dashboard_messages WHERE t > ? AND group_id IN (${marks(n)}) ORDER BY t, id LIMIT ?`,
  itemPage: 'SELECT id, kind, topic FROM dashboard_knowledge_items WHERE id > ? ORDER BY id LIMIT ?',
  addKey: 'UPDATE dashboard_knowledge_items SET dedupe_key = ? WHERE id = ? AND dedupe_key IS NULL AND NOT EXISTS (SELECT 1 FROM dashboard_knowledge_items WHERE dedupe_key = ?)',
  keys: (n: number) => `SELECT dedupe_key FROM dashboard_knowledge_items WHERE dedupe_key IS NOT NULL AND dedupe_key IN (${marks(n)})`,
  putItem: 'INSERT INTO dashboard_knowledge_items (id, created_at, kind, topic, summary, confidence, source_refs, dedupe_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  putSource: 'INSERT INTO dashboard_knowledge_sources (message_id, item_id) VALUES (?, ?) ON CONFLICT(message_id, item_id) DO NOTHING',
} as const;

/** A lease row owner token in job_leases; null when another run holds an unexpired lease. */
export async function takeLease(sql: SqlDb, key: string, now: number): Promise<string | null> {
  const owner = crypto.randomUUID();
  const got = await sql.prepare(LEASE_SQL.lease).bind(leaseName(key), owner, now + LEASE_MS, new Date(now).toISOString(), now).run();
  return got.changes === 1 ? owner : null;
}
export async function dropLease(sql: SqlDb, key: string, value: string): Promise<void> {
  await sql.prepare(LEASE_SQL.unlease).bind(leaseName(key), value).run();
}

async function metaValue(sql: SqlDb, key: string): Promise<string | undefined> {
  const row = await sql.prepare(KNOWLEDGE_SQL.meta).bind(key).first<{ value: string }>();
  return row ? String(row.value) : undefined;
}

const dedupeKey = async (material: string) => (await sha256Hex(material)).slice(0, 16);

/**
 * Items copied from the bot have no dedupe key yet. Keys are added for every item whenever the review revision moved
 * since the last pass (a copy changes it); this job records the revision it wrote itself, so its own batches do not
 * trigger a pass. Keyset pages over the primary key.
 */
async function backfillKeys(sql: SqlDb): Promise<void> {
  const revision = await metaValue(sql, 'revision') ?? '';
  const marker = await sql.prepare(LEASE_SQL.get).bind('knowledge_keys').first<{ value: string }>();
  if (marker && String(marker.value) === revision) return;
  let after = '';
  for (;;) {
    const page = await sql.prepare(KNOWLEDGE_SQL.itemPage).bind(after, KEY_PAGE).all<{ id: string; kind: string; topic: string }>();
    if (!page.length) break;
    const statements: SqlStatement[] = [];
    for (const item of page) {
      const key = await dedupeKey(dedupeMaterial(item.kind, item.topic));
      statements.push(sql.prepare(KNOWLEDGE_SQL.addKey).bind(key, item.id, key));
    }
    for (let i = 0; i < statements.length; i += BATCH_STATEMENTS) await sql.batch(statements.slice(i, i + BATCH_STATEMENTS));
    after = page[page.length - 1].id;
    if (page.length < KEY_PAGE) break;
  }
  await sql.prepare(LEASE_SQL.set).bind('knowledge_keys', revision).run();
}

async function loadState(sql: SqlDb): Promise<KnowledgeState | undefined> {
  const raw = await metaValue(sql, 'knowledge_state');
  if (raw === undefined) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.cursorTime === 'string') return { ...parsed, consecutiveFailures: Number(parsed.consecutiveFailures) || 0 };
  } catch { /* fall through */ }
  return undefined;
}

const stateStatement = (sql: SqlDb, state: KnowledgeState) => sql.prepare(KNOWLEDGE_SQL.setMeta).bind('knowledge_state', JSON.stringify(state));

export async function runCloudKnowledge(opts: CloudKnowledgeOptions): Promise<CloudKnowledgeResult> {
  const { sql } = opts;
  const groups = [...new Set(opts.groups)].sort((a, b) => a - b);
  const result: CloudKnowledgeResult = { status: 'not_configured', added: 0, scanned: 0, batches: 0 };
  if (!groups.length) return result;
  const clock = opts.now ?? Date.now;
  const started = clock();
  const lease = await takeLease(sql, 'knowledge_lease', started);
  if (!lease) return { ...result, status: 'locked' };
  try {
    const state = await loadState(sql);
    if (!state) {
      await stateStatement(sql, { cursorTime: new Date(started).toISOString(), lastRunAt: new Date(started).toISOString(), consecutiveFailures: 0 }).run();
      return { ...result, status: 'started' };
    }
    if (!opts.force && state.nextRetryAt && started < Date.parse(state.nextRetryAt)) return { ...result, status: 'backoff_pending' };
    await backfillKeys(sql);
    const batchSize = opts.batchSize ?? KNOWLEDGE_BATCH;
    const maxBatches = opts.maxBatches ?? KNOWLEDGE_MAX_BATCHES;
    const budget = opts.budgetMs ?? 10 * 60_000;
    result.status = 'no_new_messages';
    while (result.batches < maxBatches && clock() - started < budget) {
      const now = clock();
      const at = new Date(now).toISOString();
      const batch: DashMessage[] = (await sql.prepare(KNOWLEDGE_SQL.pending(groups.length)).bind(state.cursorTime, ...groups, batchSize).all<Record<string, SqlValue>>())
        .map(r => ({ id: String(r.id), t: String(r.t), role: r.role as DashMessage['role'], speaker: String(r.speaker), text: String(r.text), ...(r.group_id === null ? {} : { groupId: Number(r.group_id) }) }));
      if (!batch.length) {
        if (!result.batches) await stateStatement(sql, { ...state, lastRunAt: at }).run();
        break;
      }
      result.batches++;
      const failed = async (reason: string): Promise<CloudKnowledgeResult> => {
        state.consecutiveFailures = (state.consecutiveFailures ?? 0) + 1;
        state.lastError = reason;
        state.nextRetryAt = new Date(now + knowledgeBackoffMinutes(state.consecutiveFailures) * 60_000).toISOString();
        await stateStatement(sql, state).run();
        return { ...result, status: 'error', reason };
      };
      let raw: string;
      try { raw = await opts.generate(KNOWLEDGE_SYSTEM, knowledgePrompt(batch), KNOWLEDGE_TIMEOUT_MS); } catch { return await failed('model_error'); }
      let candidates: KnowledgeCandidate[];
      try { candidates = parseKnowledgeReply(raw, batch); } catch { return await failed('invalid_json'); }

      const keyed = await Promise.all(candidates.map(async c => ({ ...c, key: await dedupeKey(c.material) })));
      const existing = new Set<string>();
      const wanted = [...new Set(keyed.map(c => c.key))];
      for (let i = 0; i < wanted.length; i += IN_CHUNK) {
        const chunk = wanted.slice(i, i + IN_CHUNK);
        for (const row of await sql.prepare(KNOWLEDGE_SQL.keys(chunk.length)).bind(...chunk).all<{ dedupe_key: string }>()) existing.add(String(row.dedupe_key));
      }
      const statements: SqlStatement[] = [];
      let added = 0;
      for (const { material: _m, key, ...item } of keyed) {
        if (existing.has(key)) continue;
        existing.add(key);
        const id = crypto.randomUUID();
        statements.push(sql.prepare(KNOWLEDGE_SQL.putItem).bind(id, at, item.kind, item.topic, item.summary, item.confidence, JSON.stringify(item.sourceRefs), key));
        for (const source of new Set(item.sourceRefs.map(r => r.id))) statements.push(sql.prepare(KNOWLEDGE_SQL.putSource).bind(source, id));
        added++;
      }
      const next: KnowledgeState = { cursorTime: batch[batch.length - 1].t, lastRunAt: at, consecutiveFailures: 0 };
      statements.push(stateStatement(sql, next));
      if (added) {
        // The review job finds new items through their sources, on its next rebuild.
        const revision = `knowledge:${at}:${crypto.randomUUID()}`;
        statements.push(sql.prepare(KNOWLEDGE_SQL.setMeta).bind('revision', revision));
        statements.push(sql.prepare(LEASE_SQL.set).bind('knowledge_keys', revision));
      }
      try { await sql.batch(statements); } catch { return await failed('write'); }
      Object.assign(state, next);
      delete state.lastError; delete state.nextRetryAt;
      result.status = 'ok';
      result.added += added;
      result.scanned += batch.length;
      if (batch.length < batchSize) break;
    }
    return result;
  } finally {
    await dropLease(sql, 'knowledge_lease', lease);
  }
}
