/**
 * #334 第 5 项: automatic topic classification (#530) of the cloud groups' public content, on the group Worker's Cron
 * Trigger (src/group-agent/content-jobs.ts, CLOUD_CONTENT=topics). The bot's classify-run.ts against D1:
 *
 * - Items: the public Q&A and 群友讨论 of these groups in the last `days` days, the way the public route shows them
 *   (cloud-distill.ts cloudConversations), and public 精华 created in that window that cite one of their messages.
 *   Unpaired bot posts are dropped (classify.ts classifyItemsFromPublic, #613).
 * - Queue: topic_classify_seen and topic_classify_pending (0017) in place of classify-queue.json. The first run without
 *   a baseline (no copied queue) records what is public now and classifies none of it, like the bot's first run.
 *   Later, new ids are queued; an id leaves the queue when it is assigned, no longer current, or after three invalid
 *   answers. An invalid reply (not JSON) changes nothing and the next run tries again.
 * - Model: pinned to DeepSeek V4.1 Flash, the default setting's DeepSeek tiers (the caller's generate). The prompt and
 * the parser are the bot's (classify.ts).
 * - Output: cloud_topic_assignments (0017) keeps the model's row (status, score, tags); an applied row is also written to
 *   topic_assignments (0013), which the public routes read. Both inserts leave an existing row alone, so a human
 *   correction copied from the origin is never overwritten. Pending rows (score below 0.8) wait for an admin.
 * - Answers (#1334): published answers (0004 `entries`) whose own `topicId` is empty and whose source Q&A has no row yet are
 *   swept in too, whatever their age (all history, SWEEP_MAX sources per run), so the stock and every new answer reach a folder. Each source is queued once (the
 *   `sweep:<id>` rows of topic_classify_seen, kind 'knowledge': the CHECK of 0017 allows no new kind and a migration is
 *   not worth a marker; the orphan cleanup may drop a marker, then the source is tried again); a source that is not public yet is read again after 1h, 6h and 24h and then given up (#1430); an invalid reply three times drops it, and the answer stays visible under
 *   「未归类」. A model failure never blocks publishing: publishing is another job.
 * - One run at a time (lease in topic_classify_meta). Writes the `owner` marker, so the origin's projection copy keeps
 *   these rows (projection-copy.ts). Logs carry counts and codes only.
 *
 * No Node or config imports: the Worker bundles this file.
 */
import type { SqlDb, SqlStatement } from '../db/sql.js';
import { bumpProjectionRevision } from '../db/projection-revision.js';
import { cloudConversations, ofGroups } from '../entries/cloud-distill.js';
import type { ContentGenerate } from '../dashboard/cloud-knowledge.js';
import { buildClassifyRequest, chunkItems, classifyItemsFromPublic, parseClassifyReply, type ClassifyItem, type Folder } from './classify.js';

export interface CloudTopicsOptions {
  sql: SqlDb;
  groups: readonly number[];
  /** The pinned classifier (one call per batch). */
  generate: ContentGenerate;
  /** Days of public content observed, today included. */
  days: number;
  now?: () => number;
  maxBatches?: number;
  batchSize?: number;
}

export interface CloudTopicsResult {
  status: 'not_configured' | 'locked' | 'seeded' | 'no_folders' | 'idle' | 'ok' | 'error';
  reason?: string;
  /** Ids newly queued this run. */
  queued: number;
  /** Ids the model assigned this run (applied or pending). */
  assigned: number;
  /** Ids left waiting after this run. */
  waiting: number;
  calls: number;
}

const IN_CHUNK = 90;
const DAY_MS = 86_400_000;
const LEASE_MS = 14 * 60_000;
const BATCH_STATEMENTS = 50;
export const TOPICS_MAX_BATCHES = 4;
export const CLASSIFY_TIMEOUT_MS = 120_000;
const MAX_ATTEMPTS = 3;
/** Sources read per run; the rest wait for the next run, so the sweep covers all of history in batches (#1430). */
const SWEEP_MAX = 400;
/** A source that is not public yet (publishing and the public sync can differ by a while) is read again after these
 * delays, one per miss; after the last miss it is given up and the answer stays 「未归类」 (#1430). */
export const SWEEP_RETRY_MS = [3_600_000, 6 * 3_600_000, 24 * 3_600_000] as const;
const MISS_PREFIX = 'sweepmiss';
/** `sweepmiss<n>@<epoch ms>:<source id>` in topic_classify_seen: the CHECK of 0017 allows no new kind or meta key. */
const missMark = (n: number, at: number, id: string) => `${MISS_PREFIX}${n}@${at}:${id}`;
const SWEEP_PREFIX = 'sweep:';
const sweepMark = (id: string) => `${SWEEP_PREFIX}${id}`;
const marks = (n: number) => Array(n).fill('?').join(', ');

export const TOPICS_SQL = {
  lease: `INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at)
    VALUES ('topic_classify', ?, ?, NULL, ?)
    ON CONFLICT(job_name) DO UPDATE SET owner = excluded.owner, lease_until = excluded.lease_until, updated_at = excluded.updated_at
    WHERE job_leases.lease_until <= ?`,
  unlease: "DELETE FROM job_leases WHERE job_name = 'topic_classify' AND owner = ?",
  meta: "SELECT value FROM kv_state WHERE namespace = 'topic_classify' AND key = ?",
  seeded: "INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('topic_classify', 'seeded', '1', ?) ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  owner: "INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('topic_classify', 'owner', 'cloud', ?) ON CONFLICT(namespace, key) DO NOTHING",
  knowledgeSince: 'SELECT id, created_at, topic, summary, source_ids FROM public_knowledge WHERE created_at >= ? ORDER BY created_at, id',
  // Sources of published answers that sit in no folder yet: no own topic, no applied or pending row for the source or
  // for the migrated 精华 (the order answerFolder reads, src/entries/topic-place.ts).
  unplacedSources: `SELECT DISTINCT s.source_id FROM entry_sources s JOIN entries e ON e.id = s.entry_id
    WHERE e.status = 'published' AND e.topic_id IS NULL AND s.source_id > ?
      AND NOT EXISTS (SELECT 1 FROM topic_labels a WHERE a.kind = 'qa' AND a.content_id = s.source_id)
      AND NOT EXISTS (SELECT 1 FROM topic_labels k WHERE k.kind = 'knowledge' AND 'knowledge-' || k.content_id = e.id)
    ORDER BY s.source_id LIMIT ${SWEEP_MAX}`,
  misses: `SELECT content_id FROM topic_classify_queue WHERE status = 'seen' AND kind = 'knowledge' AND content_id LIKE '${MISS_PREFIX}%'`,
  dropSeen: 'DELETE FROM topic_classify_queue WHERE kind = ? AND content_id = ?',
  seen: (n: number) => `SELECT content_id FROM topic_classify_queue WHERE kind = ? AND content_id IN (${marks(n)})`,
  putSeen: "INSERT INTO topic_classify_queue (kind, content_id, status, attempts, updated_at) VALUES (?, ?, 'seen', 0, ?) ON CONFLICT(kind, content_id) DO NOTHING",
  // The whole queue: ids that are no longer current leave pending (the bot's classifyIncoming) while staying as 'seen'
  // so they are not queued again. Each item leaves pending after success, withdrawal, or three invalid answers.
  pending: "SELECT kind, content_id, attempts FROM topic_classify_queue WHERE status = 'pending' ORDER BY kind, content_id",
  putPending: "INSERT INTO topic_classify_queue (kind, content_id, status, attempts, updated_at) VALUES (?, ?, 'pending', 0, ?) ON CONFLICT(kind, content_id) DO NOTHING",
  setAttempts: 'UPDATE topic_classify_queue SET attempts = ?, updated_at = ? WHERE kind = ? AND content_id = ?',
  markSeen: "UPDATE topic_classify_queue SET status = 'seen', attempts = 0, updated_at = ? WHERE kind = ? AND content_id = ?",
  assigned: (n: number) => `SELECT content_id FROM topic_labels WHERE kind = ? AND content_id IN (${marks(n)})`,
  // The catalog: a handful of nodes, assembled into top-level folders with their child steps.
  folders: 'SELECT id, name, intro, parent_id, position FROM topic_nodes ORDER BY position, id',
  putLabel: `INSERT INTO topic_labels (kind, content_id, topic_id, sub_id, tags, status, source, model, confidence, locked, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'model', ?, ?, 0, ?) ON CONFLICT(kind, content_id) DO NOTHING`,
} as const;

async function inChunks<T>(ids: readonly string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += IN_CHUNK) out.push(...await read(unique.slice(i, i + IN_CHUNK)));
  return out;
}
async function batches(sql: SqlDb, statements: SqlStatement[]): Promise<void> {
  for (let i = 0; i < statements.length; i += BATCH_STATEMENTS) await sql.batch(statements.slice(i, i + BATCH_STATEMENTS));
}
const keyOf = (kind: string, id: string) => `${kind}:${id}`;
/** The `seen` bag of an item: 群友讨论 have their own, like classify-queue.json. */
const seenKind = (item: ClassifyItem) => item.discussion ? 'discussion' : item.kind;

/** Public 精华 created since `since` that cite a message of `groups`. */
async function cloudKnowledge(sql: SqlDb, groups: readonly number[], since: string): Promise<{ id: string; topic: string; summary: string }[]> {
  const rows = await sql.prepare(TOPICS_SQL.knowledgeSince).bind(since).all<{ id: string; topic: string; summary: string; source_ids: string }>();
  const items = rows.flatMap(r => {
    try {
      const sources = JSON.parse(String(r.source_ids));
      return Array.isArray(sources) ? [{ id: String(r.id), topic: String(r.topic), summary: String(r.summary), sources: sources.map(String) }] : [];
    } catch { return []; }
  });
  const own = await ofGroups(sql, items.flatMap(k => k.sources), groups);
  return items.filter(k => k.sources.some(id => own.has(id))).map(({ id, topic, summary }) => ({ id, topic, summary }));
}

async function readFolders(sql: SqlDb): Promise<Folder[]> {
  const rows = await sql.prepare(TOPICS_SQL.folders).all<{ id: string; name: string; intro: string; parent_id: string | null }>();
  const children = new Map<string, { id: string; name: string }[]>();
  for (const row of rows) {
    if (!row.parent_id) continue;
    const parentId = String(row.parent_id);
    const list = children.get(parentId) ?? [];
    list.push({ id: String(row.id), name: String(row.name) });
    children.set(parentId, list);
  }
  return rows.filter(row => !row.parent_id).map(row => {
    const id = String(row.id);
    const subs = children.get(id) ?? [];
    return { id, name: String(row.name), intro: String(row.intro), steps: subs.map(s => s.name), stepIds: subs.map(s => s.id) };
  });
}

/** Ids among `ids` of this kind that already have a row in topic_labels (human or model). */
async function assignedIds(sql: SqlDb, kind: string, ids: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const r of await inChunks(ids, chunk => sql.prepare(TOPICS_SQL.assigned(chunk.length)).bind(kind, ...chunk).all<{ content_id: string }>())) out.add(String(r.content_id));
  return out;
}

export async function runCloudTopics(opts: CloudTopicsOptions): Promise<CloudTopicsResult> {
  const { sql } = opts;
  const groups = [...new Set(opts.groups)].sort((a, b) => a - b);
  const result: CloudTopicsResult = { status: 'not_configured', queued: 0, assigned: 0, waiting: 0, calls: 0 };
  if (!groups.length) return result;
  const clock = opts.now ?? Date.now;
  const started = clock();
  const startedIso = new Date(started).toISOString();
  const leaseOwner = crypto.randomUUID();
  if ((await sql.prepare(TOPICS_SQL.lease).bind(leaseOwner, started + LEASE_MS, startedIso, started).run()).changes !== 1) return { ...result, status: 'locked' };
  try {
    await sql.prepare(TOPICS_SQL.owner).bind(startedIso).run();
    const days = Math.min(31, Math.max(1, Math.floor(opts.days || 7)));
    const since = new Date(started - days * DAY_MS).toISOString();
    const current = classifyItemsFromPublic(await cloudConversations(sql, groups, since), await cloudKnowledge(sql, groups, since));

    // Observe: the first run is a baseline, later runs queue what they have not seen.
    const seeded = (await sql.prepare(TOPICS_SQL.meta).bind('seeded').first<{ value: string }>())?.value === '1';
    if (!seeded) {
      await batches(sql, [...current.map(item => sql.prepare(TOPICS_SQL.putSeen).bind(seenKind(item), item.id, startedIso)), sql.prepare(TOPICS_SQL.seeded).bind(startedIso)]);
      return { ...result, status: 'seeded' };
    }
    const seen = new Set<string>();
    for (const kind of ['qa', 'knowledge', 'discussion']) {
      const ids = current.filter(item => seenKind(item) === kind).map(item => item.id);
      for (const r of await inChunks(ids, chunk => sql.prepare(TOPICS_SQL.seen(chunk.length)).bind(kind, ...chunk).all<{ content_id: string }>())) seen.add(keyOf(kind, String(r.content_id)));
    }
    const fresh = current.filter(item => !seen.has(keyOf(seenKind(item), item.id)));
    await batches(sql, fresh.flatMap(item => item.discussion
      ? [sql.prepare(TOPICS_SQL.putSeen).bind('discussion', item.id, startedIso), sql.prepare(TOPICS_SQL.putPending).bind(item.kind, item.id, startedIso)]
      : [sql.prepare(TOPICS_SQL.putPending).bind(item.kind, item.id, startedIso)]));
    result.queued = fresh.length;

    // Sweep (#1334): sources of published answers that are in no folder, whatever their age.
    const queueNow = await sql.prepare(TOPICS_SQL.pending).all<{ kind: 'qa' | 'knowledge'; content_id: string; attempts: number }>();
    const queuedQa = new Set(queueNow.filter(q => q.kind === 'qa').map(q => String(q.content_id)));
    // Misses first: a source still waiting out its retry delay is skipped like a given-up one.
    const misses = new Map<string, { n: number; at: number; mark: string }[]>();
    for (const r of await sql.prepare(TOPICS_SQL.misses).all<{ content_id: string }>()) {
      const m = /^sweepmiss(\d+)@(\d+):(.+)$/.exec(String(r.content_id));
      if (m) (misses.get(m[3]) ?? misses.set(m[3], []).get(m[3])!).push({ n: Number(m[1]), at: Number(m[2]), mark: String(r.content_id) });
    }
    const lastMiss = (id: string) => (misses.get(id) ?? []).reduce<{ n: number; at: number } | undefined>((a, b) => !a || b.n > a.n ? b : a, undefined);
    const due = (id: string) => { const miss = lastMiss(id); return !miss || started >= miss.at + SWEEP_RETRY_MS[Math.min(miss.n, SWEEP_RETRY_MS.length) - 1]; };
    // Page by source id and keep only the sources that need work this run (new, due for a retry, or read and still
    // queued). Given-up and waiting ones are skipped, so they cannot fill the window and starve later sources (#1430).
    const active = new Set<string>();
    const swept = new Set<string>();
    for (let cursor = ''; active.size < SWEEP_MAX;) {
      const page = (await sql.prepare(TOPICS_SQL.unplacedSources).bind(cursor).all<{ source_id: string }>()).map(r => String(r.source_id));
      if (!page.length) break;
      cursor = page[page.length - 1];
      const done = new Set<string>();
      for (const r of await inChunks(page.map(sweepMark), chunk => sql.prepare(TOPICS_SQL.seen(chunk.length)).bind('knowledge', ...chunk).all<{ content_id: string }>())) done.add(String(r.content_id).slice(SWEEP_PREFIX.length));
      for (const id of page) {
        if (active.size >= SWEEP_MAX) break;
        if (done.has(id)) { swept.add(id); if (queuedQa.has(id)) active.add(id); } else if (due(id)) active.add(id);
      }
      if (page.length < SWEEP_MAX) break;
    }
    if (active.size) {
      // Full history, not a window: the answer's source can be any age. Bounded by SWEEP_MAX sources per run.
      const items = classifyItemsFromPublic((await cloudConversations(sql, groups, new Date(0).toISOString())).filter(c => active.has(c.id)), []);
      const have = new Set(current.map(item => keyOf(item.kind, item.id)));
      const found = new Set(items.map(item => item.id));
      const writes: SqlStatement[] = [];
      for (const item of items) {
        if (have.has(keyOf(item.kind, item.id))) continue;
        current.push(item);
        if (!swept.has(item.id)) {
          if (item.discussion) writes.push(sql.prepare(TOPICS_SQL.putSeen).bind('discussion', item.id, startedIso));
          writes.push(sql.prepare(TOPICS_SQL.putPending).bind(item.kind, item.id, startedIso));
          result.queued++;
        }
      }
      for (const id of active) {
        if (swept.has(id)) continue;
        const prior = misses.get(id) ?? [];
        const n = (lastMiss(id)?.n ?? 0) + 1;
        if (found.has(id) || n > SWEEP_RETRY_MS.length) {
          // Read (queued now), or given up after the last retry: marked once so it is not read again.
          writes.push(sql.prepare(TOPICS_SQL.putSeen).bind('knowledge', sweepMark(id), startedIso));
        } else {
          writes.push(sql.prepare(TOPICS_SQL.putSeen).bind('knowledge', missMark(n, started, id), startedIso));
        }
        for (const m of prior) writes.push(sql.prepare(TOPICS_SQL.dropSeen).bind('knowledge', m.mark));
      }
      await batches(sql, writes);
    }

    // Settle: ids no longer current, or already assigned, move from 'pending' to 'seen'.
    const queue = await sql.prepare(TOPICS_SQL.pending).all<{ kind: 'qa' | 'knowledge'; content_id: string; attempts: number }>();
    const live = new Map(current.map(item => [keyOf(item.kind, item.id), item]));
    const assigned = new Map<string, Set<string>>();
    for (const kind of ['qa', 'knowledge']) assigned.set(kind, await assignedIds(sql, kind, queue.filter(q => q.kind === kind && live.has(keyOf(kind, q.content_id))).map(q => String(q.content_id))));
    const attempts = new Map<string, number>();
    const drops: SqlStatement[] = [];
    for (const q of queue) {
      const item = live.get(keyOf(q.kind, String(q.content_id)));
      if (!item || assigned.get(q.kind)!.has(item.id)) drops.push(sql.prepare(TOPICS_SQL.markSeen).bind(startedIso, q.kind, q.content_id));
      else attempts.set(keyOf(q.kind, item.id), Number(q.attempts));
    }
    await batches(sql, drops);
    // In the order of the public content, like the bot's batches.
    const waiting = current.filter(item => attempts.has(keyOf(item.kind, item.id))).map(item => ({ item, attempts: attempts.get(keyOf(item.kind, item.id))! }));
    result.waiting = waiting.length;
    if (!waiting.length) return { ...result, status: 'idle' };
    const folders = await readFolders(sql);
    if (!folders.length) return { ...result, status: 'no_folders' };

    result.status = 'ok';
    for (const batch of chunkItems(waiting.map(w => w.item), opts.batchSize).slice(0, opts.maxBatches ?? TOPICS_MAX_BATCHES)) {
      const request = buildClassifyRequest(folders, batch);
      result.calls++;
      let parsed: ReturnType<typeof parseClassifyReply>;
      try {
        parsed = parseClassifyReply(await opts.generate(request.system, request.user, CLASSIFY_TIMEOUT_MS), batch, folders);
      } catch (error) {
        // Like the bot: a failed call or an unreadable reply leaves the queue as it was; the next run tries again.
        return { ...result, status: 'error', reason: error instanceof SyntaxError || (error instanceof Error && /classify output/.test(error.message)) ? 'invalid_json' : 'model_error' };
      }
      const at = new Date(clock()).toISOString();
      const statements: SqlStatement[] = [];
      let appliedAny = false;
      for (const item of batch) {
        const row = parsed.get(item.id);
        const key = keyOf(item.kind, item.id);
        if (row) {
          statements.push(sql.prepare(TOPICS_SQL.putLabel).bind(row.kind, row.contentId, row.topicId, row.subId, JSON.stringify(row.tags), row.status, row.model, row.confidence, at));
          statements.push(sql.prepare(TOPICS_SQL.markSeen).bind(at, item.kind, item.id));
          if (row.status === 'applied') appliedAny = true;
          result.assigned++;
          result.waiting--;
          continue;
        }
        const next = (attempts.get(key) ?? 0) + 1;
        if (next >= MAX_ATTEMPTS) { statements.push(sql.prepare(TOPICS_SQL.markSeen).bind(at, item.kind, item.id)); result.waiting--; }
        else statements.push(sql.prepare(TOPICS_SQL.setAttempts).bind(next, at, item.kind, item.id));
      }
      if (appliedAny) statements.push(bumpProjectionRevision(sql, 'topics', at));
      await batches(sql, statements);
    }
    return result;
  } finally {
    await sql.prepare(TOPICS_SQL.unlease).bind(leaseOwner).run();
  }
}
