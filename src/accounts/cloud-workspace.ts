/**
 * #334 第 7 项: the group Worker writes the cloud groups' part of each bound member's "我的问答" object (#735), so the
 * workspace does not need the Mac for them. Runs on the group Worker's Cron Trigger (src/group-agent/workspace-job.ts)
 * when CLOUD_CONTENT names `workspace`.
 *
 * - Input: the raw rows of the cloud groups' R2 segments (cloud-groups/<groupId>/sessions/, #334 ingest) and the live
 *   QQ bindings in D1. Raw text is read from R2 and written only into the member's private R2 object, never into D1.
 *   #1172 第 2 步: once every group is whole in D1 group_messages (0050, backfill complete), the raw rows come from
 *   there, every row as the segments hold them (flagged ones too: the member's own private rows stay in their object);
 *   otherwise, or when D1 fails, from R2 as before.
 * - Output: SESSION_BUCKET `workspace/cloud/v1/<account id>.json`, the same body as the origin's object
 *   (src/accounts/workspace-index.ts: own questions and 夹夹's answers cut to the workspace's lengths, a one-way
 *   digest of the QQ number, no QQ number in key or body). Items are built by the same code as the origin's
 *   (workspace-items.ts). Only the viewer's own workspace route reads it (gateway/worker/workspace-route.js).
 * - Split with the origin: the cut-off `since` (cloud_workspace_meta, 0019) is set by the first run. The cloud object
 *   holds cloud groups' rows from `since` on; a staging bot with QQBOT_CLOUD_WORKSPACE=1 leaves exactly those out of
 *   its own object (workspace-sync.ts). The reader shows both.
 * - Incremental and idempotent: every run rebuilds the items of the last WINDOW_DAYS store days (and the days a missed
 *   run left) and keeps the object's older items. An object that is new, or was built for another QQ, starts from the
 *   window and is then filled backwards BACKFILL_DAYS per run until `since` (customMetadata `from`). An object is only
 *   written when its content changed; objects of accounts with no live binding are deleted. A run whose inputs are
 *   unchanged (listed keys, bindings, objects) does nothing. One run at a time (lease). Logs counts only.
 *
 * No Node or config imports: the Worker bundles this file.
 */
import type { SqlDb } from '../db/sql.js';
import { acquireLease, releaseLease } from '../db/job-leases.js';
import { getKv, setKv, setKvIfAbsent } from '../db/kv-state.js';
import type { SessionEntry } from '../session-types.js';
import { addDays, d1RawStamp, listGroupRaw, rawIdOf, readD1Raw, readObjects, type D1Raw, type Listed, type RawBucket } from '../dashboard/cloud-projection.js';
import { storeDayOf } from '../dashboard/message-rules.js';
import { sha256Hex } from '../dashboard/review-core.js';
import { CLOUD_INDEX_PREFIX, cloudIndexKey, parseMemberIndex, qqDigest, userIdOfCloudKey, type IndexItem, type MemberIndex } from './workspace-index.js';
import { buildMemberIndex, groupItemsWith } from './workspace-items.js';

/** The R2 binding as this job uses it. */
export interface WorkspaceBucket extends RawBucket {
  list(options: { prefix: string; startAfter?: string; cursor?: string; include?: ('customMetadata' | 'httpMetadata')[] }): Promise<{ objects: { key: string; customMetadata?: Record<string, string> }[]; truncated: boolean; cursor?: string }>;
  put(key: string, body: string, options: { customMetadata: Record<string, string>; httpMetadata: { contentType: string } }): Promise<unknown>;
  delete(key: string): Promise<unknown>;
}

export interface CloudWorkspaceOptions {
  sql: SqlDb;
  bucket: WorkspaceBucket;
  /** CLOUD_GROUPS ∩ DASHBOARD_GROUPS (content-jobs.ts contentGroups). */
  groups: readonly number[];
  now?: () => number;
  log?: (event: string, data: Record<string, number | string | boolean>) => void;
}

export interface CloudWorkspaceResult {
  status: 'not_configured' | 'locked' | 'unchanged' | 'built';
  members?: number;
  written?: number;
  unchanged?: number;
  removed?: number;
  /** Objects still being filled backwards towards `since`. */
  backfilling?: number;
}

/** Store days rebuilt every run: today and yesterday, so a question near midnight still gets its answer. */
export const WINDOW_DAYS = 2;
/** After an outage at most this many days are caught up; older days of the gap stay as they were. */
export const CATCH_UP_DAYS = 31;
/** Days a run reads to fill new objects backwards. Bounds the R2 reads of one run (one object per ingested message). */
export const BACKFILL_DAYS = 7;
const LEASE_MS = 10 * 60_000;
export const CLOUD_WORKSPACE_NAMESPACE = 'cloud_workspace';
export const CLOUD_WORKSPACE_LEASE = 'cloud_workspace';

export const WORKSPACE_SQL = {
  /** Every live binding: the partial index qq_bindings_live_user holds exactly these rows. */
  bound: "SELECT user_id, qq_id FROM qq_bindings WHERE status = 'bound' ORDER BY user_id",
} as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const maxDay = (...days: string[]) => days.reduce((a, b) => (a > b ? a : b));
const contentOf = (index: MemberIndex) => sha256Hex(JSON.stringify({ ...index, at: '' }));

async function meta(sql: SqlDb, key: string): Promise<string | undefined> {
  return (await getKv(sql, CLOUD_WORKSPACE_NAMESPACE, key)) ?? undefined;
}

interface Existing { qq?: string; from?: string; content?: string }
async function listObjects(bucket: WorkspaceBucket): Promise<Map<string, Existing>> {
  const out = new Map<string, Existing>();
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: CLOUD_INDEX_PREFIX, include: ['customMetadata'], ...(cursor ? { cursor } : {}) });
    for (const obj of page.objects) {
      const id = userIdOfCloudKey(obj.key);
      if (!id) continue;
      const m = obj.customMetadata ?? {};
      out.set(id, { ...(m.qq ? { qq: m.qq } : {}), ...(DAY.test(m.from ?? '') ? { from: m.from } : {}), ...(m.content ? { content: m.content } : {}) });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

async function readIndex(bucket: WorkspaceBucket, userId: string): Promise<MemberIndex | undefined> {
  const obj = await bucket.get(cloudIndexKey(userId));
  if (!obj) return undefined;
  try { return parseMemberIndex(JSON.parse(new TextDecoder().decode(await obj.arrayBuffer()))); } catch { return undefined; }
}

async function list(bucket: WorkspaceBucket, groups: readonly number[], from: string, to: string): Promise<Listed[]> {
  const listed: Listed[] = [];
  // One more day for pairing context, as the review job reads.
  // #1001: sealed days as one object each, like the review job.
  for (const group of groups) listed.push(...await listGroupRaw(bucket, group, addDays(from, -1), to));
  return listed.sort((a, b) => a.group - b.group || a.day.localeCompare(b.day) || a.seq - b.seq);
}
async function read(bucket: WorkspaceBucket, listed: readonly Listed[]): Promise<SessionEntry[]> {
  return (await readObjects(bucket, listed)).flat();
}

export async function runCloudWorkspace(opts: CloudWorkspaceOptions): Promise<CloudWorkspaceResult> {
  const { sql, bucket } = opts;
  const groups = [...new Set(opts.groups)].sort((a, b) => a - b);
  if (!groups.length) return { status: 'not_configured' };
  const now = opts.now?.() ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const leaseOwner = crypto.randomUUID();
  const leased = await acquireLease(sql, { jobName: CLOUD_WORKSPACE_LEASE, owner: leaseOwner, ttlMs: LEASE_MS, nowMs: now });
  if (!leased) return { status: 'locked' };
  try {
    // The cut-off is set once, by the first run, and never moves: the origin leaves out exactly what is after it.
    await setKvIfAbsent(sql, CLOUD_WORKSPACE_NAMESPACE, 'since', nowIso, nowIso);
    const since = (await meta(sql, 'since'))!;
    const sinceDay = storeDayOf(since);
    const today = storeDayOf(nowIso);
    // Rebuilt for every object: the window, reaching back to the last finished run after an outage (bounded).
    const floor = maxDay(sinceDay, addDays(today, 1 - CATCH_UP_DAYS));
    const cursor = await meta(sql, 'cursor');
    const windowFrom = maxDay(floor, addDays(today, 1 - WINDOW_DAYS));
    const from = DAY.test(cursor ?? '') && cursor! < windowFrom ? maxDay(floor, cursor!) : windowFrom;

    const bound = (await sql.prepare(WORKSPACE_SQL.bound).all<{ user_id: string; qq_id: number }>()).map(r => ({ userId: String(r.user_id), qqId: Number(r.qq_id) }));
    const digests = new Map<string, string>();
    for (const b of bound) digests.set(b.userId, await qqDigest(b.qqId));
    const existing = await listObjects(bucket);
    // Where each object's items start. A new object, or one built for another QQ, starts with this run's window.
    const current = (userId: string) => { const e = existing.get(userId); return !!e && e.qq === digests.get(userId) && !!e.from; };
    const startOf = new Map(bound.map(b => [b.userId, current(b.userId) && existing.get(b.userId)!.from! < from ? existing.get(b.userId)!.from! : from]));
    // Fill backwards: the objects with the latest start still after `since` get the BACKFILL_DAYS before it. Others wait.
    const behind = [...startOf.values()].filter(day => day > sinceDay);
    const backTo = behind.length ? addDays(maxDay(...behind), -1) : undefined;
    const backFrom = backTo ? maxDay(sinceDay, addDays(backTo, 1 - BACKFILL_DAYS)) : undefined;

    // #1172 第 2 步: D1 when every group is whole there (the stamps replace the listed keys), otherwise R2. The ranges
    // are list()'s: one more day before each for pairing context.
    const d1: D1Raw = { sql, reader: 'workspace', ...(opts.log ? { log: opts.log } : {}) };
    const windowStamp = await d1RawStamp(d1, groups, addDays(from, -1), today);
    const backStamp = windowStamp === undefined ? undefined : backTo ? await d1RawStamp(d1, groups, addDays(backFrom!, -1), backTo) : '';
    const stored = windowStamp !== undefined && backStamp !== undefined;
    const windowKeys = stored ? [] : await list(bucket, groups, from, today);
    const backKeys = stored || !backTo ? [] : await list(bucket, groups, backFrom!, backTo);
    const fingerprint = await sha256Hex(JSON.stringify({
      since, from, today, groups, back: backFrom ?? null,
      ...(stored ? { d1: [windowStamp, backStamp] } : {}),
      keys: [...windowKeys, ...backKeys].map(l => l.key),
      bound: bound.map(b => `${b.userId}:${digests.get(b.userId)}`),
      objects: [...existing].map(([id, e]) => `${id}:${e.qq ?? ''}:${e.from ?? ''}:${e.content ?? ''}`).sort(),
    }));
    if (!backTo && cursor === today && await meta(sql, 'fingerprint') === fingerprint) return { status: 'unchanged' };

    const qqIds = bound.map(b => b.qqId);
    const afterSince = (e: SessionEntry) => typeof e.t === 'string' && e.t >= since;
    const fromD1 = async (fromDay: string, toDay: string) => stored ? await readD1Raw(d1, groups, addDays(fromDay, -1), toDay, { flagged: true }) : undefined;
    const windowEntries = await fromD1(from, today) ?? await read(bucket, stored ? await list(bucket, groups, from, today) : windowKeys);
    const backEntries = backTo ? await fromD1(backFrom!, backTo) ?? await read(bucket, stored ? await list(bucket, groups, backFrom!, backTo) : backKeys) : [];
    const fresh = groupItemsWith(rawIdOf, windowEntries, qqIds, groups, e => afterSince(e) && storeDayOf(e.t) >= from);
    const filled = backTo ? groupItemsWith(rawIdOf, backEntries, qqIds, groups, e => afterSince(e) && storeDayOf(e.t) >= backFrom! && storeDayOf(e.t) <= backTo) : new Map<number, IndexItem[]>();

    let written = 0, unchanged = 0, removed = 0, backfilling = 0;
    for (const b of bound) {
      const prior = existing.get(b.userId);
      let start = startOf.get(b.userId)!;
      const extend = !!backTo && start === addDays(backTo, 1);
      let items = [...(extend ? filled.get(b.qqId) ?? [] : []), ...(fresh.get(b.qqId) ?? [])];
      let objectFrom = extend ? backFrom! : start;
      // Raw rows are only ever added, so an object that is current and gains nothing this run is left as it is.
      if (current(b.userId) && !items.length && objectFrom === prior!.from) {
        unchanged++;
        if (objectFrom > sinceDay) backfilling++;
        continue;
      }
      // The object's items before the window stay; the window's are rebuilt above.
      let kept: IndexItem[] = [];
      if (current(b.userId)) {
        const old = await readIndex(bucket, b.userId);
        if (old) kept = old.group.filter(i => storeDayOf(i.t) < from);
        // Unreadable: start again from the window, and fill backwards in the next runs.
        else { start = from; objectFrom = from; items = fresh.get(b.qqId) ?? []; }
      }
      if (objectFrom > sinceDay) backfilling++;
      const index = buildMemberIndex(digests.get(b.userId)!, [...kept, ...items], [], nowIso);
      const content = await contentOf(index);
      if (prior?.content === content && prior.qq === index.qq && prior.from === objectFrom) { unchanged++; continue; }
      await bucket.put(cloudIndexKey(b.userId), JSON.stringify(index), {
        customMetadata: { content, qq: index.qq, from: objectFrom },
        httpMetadata: { contentType: 'application/json' },
      });
      written++;
    }
    const live = new Set(bound.map(b => b.userId));
    for (const id of existing.keys()) {
      if (live.has(id)) continue;
      await bucket.delete(cloudIndexKey(id));
      removed++;
    }
    await setKv(sql, CLOUD_WORKSPACE_NAMESPACE, 'cursor', today, nowIso);
    await setKv(sql, CLOUD_WORKSPACE_NAMESPACE, 'fingerprint', fingerprint, nowIso);
    opts.log?.('cloud_workspace', { members: bound.length, written, unchanged, removed, backfilling, raw: windowEntries.length + backEntries.length });
    return { status: 'built', members: bound.length, written, unchanged, removed, backfilling };
  } finally {
    await releaseLease(sql, { jobName: CLOUD_WORKSPACE_LEASE, owner: leaseOwner });
  }
}
