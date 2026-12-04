/**
 * "我的问答" without the origin (#735). A member's own QQ questions live in one private R2 object per account,
 * written by the origin and read by the Worker; chat text never goes into D1 (decided 2026-10-15). The object
 * holds the member's raw group messages and QQ
 * private turns, already cut to the lengths the workspace shows. Public status and links are not stored:
 * both sides derive them from the public tables when a page is built, so a withdrawal or a new entry
 * shows up without rewriting any object.
 *
 * Shared by the Worker and the origin. No Node-only imports.
 */
import type { SqlDb } from '../db/sql.js';

export const WORKSPACE_INDEX_PATH = '/api/internal/workspace-index';
export const INDEX_VERSION = 1;
/** One member's own messages. More than this and the oldest drop off the workspace. */
export const INDEX_LIMITS = { group: 5000, private: 200, bytes: 8_000_000 } as const;
export const QUESTION_SOURCES = ['group', 'private', 'web'] as const;

export type QuestionStatus = 'entry' | 'public' | 'private_group' | 'only_you';
export interface MyQuestion { id: string; t: string; source: 'group' | 'private' | 'web'; question: string; answer?: string; status: QuestionStatus; url?: string; threadId?: string }
/** A raw item as stored: no status, no link. `answer` is 夹夹's reply, when there was one. */
export interface IndexItem { id: string; t: string; question: string; answer?: string }
export interface MemberIndex { v: number; qq: string; at: string; group: IndexItem[]; private: IndexItem[] }

export const cut = (s: string, n: number) => { const c = [...s]; return c.length > n ? `${c.slice(0, n).join('')}…` : s; };
export const QUESTION_MAX = 500;
export const ANSWER_MAX = 2000;
const USER_ID = /^[\w-]{1,64}$/;
const MESSAGE_ID = /^[0-9a-f]{24}$/;

/** The object key. The account id is opaque; the QQ number is never in a key. */
export function indexKey(userId: string): string {
  if (!USER_ID.test(userId)) throw new Error('bad user id');
  return `workspace/v${INDEX_VERSION}/${userId}.json`;
}
export const INDEX_PREFIX = `workspace/v${INDEX_VERSION}/`;
export function userIdOfKey(key: string): string | undefined {
  if (!key.startsWith(INDEX_PREFIX) || !key.endsWith('.json')) return undefined;
  const id = key.slice(INDEX_PREFIX.length, -'.json'.length);
  return USER_ID.test(id) ? id : undefined;
}
export const validUserId = (id: unknown): id is string => typeof id === 'string' && USER_ID.test(id);

/**
 * #334 第 7 项: the group Worker's object for the same account. It holds the cloud groups' messages from the cut-off on
 * (cloud_workspace_meta.since, gateway/migrations/0019_cloud_workspace.sql); the origin's object keeps everything else.
 * Same body, same digest check. Outside INDEX_PREFIX, so the origin's list and delete never touch it.
 */
export const CLOUD_INDEX_PREFIX = `workspace/cloud/v${INDEX_VERSION}/`;
export function cloudIndexKey(userId: string): string {
  if (!USER_ID.test(userId)) throw new Error('bad user id');
  return `${CLOUD_INDEX_PREFIX}${userId}.json`;
}
export function userIdOfCloudKey(key: string): string | undefined {
  if (!key.startsWith(CLOUD_INDEX_PREFIX) || !key.endsWith('.json')) return undefined;
  const id = key.slice(CLOUD_INDEX_PREFIX.length, -'.json'.length);
  return USER_ID.test(id) ? id : undefined;
}

/**
 * What the reader shows: the objects built for the viewer's QQ (the caller checks the digest), as one. The two writers
 * cover disjoint rows, so this only concatenates; an id in both is kept once. Newest first, capped like one object.
 */
export function mergeMemberIndexes(indexes: readonly (MemberIndex | undefined)[]): MemberIndex | undefined {
  const present = indexes.filter((i): i is MemberIndex => !!i);
  if (present.length <= 1) return present[0];
  const once = (items: IndexItem[]) => [...new Map(items.map(i => [i.id, i])).values()];
  const newest = (a: IndexItem, b: IndexItem) => b.t.localeCompare(a.t) || a.id.localeCompare(b.id);
  return {
    v: INDEX_VERSION, qq: present[0].qq, at: present.map(i => i.at).sort().at(-1)!,
    group: once(present.flatMap(i => i.group)).sort(newest).slice(0, INDEX_LIMITS.group),
    private: once(present.flatMap(i => i.private)).slice(0, INDEX_LIMITS.private),
  };
}

/** Which QQ the object was built for, so a stale object never shows after a rebind. Not reversible by reading the bucket alone. */
export async function qqDigest(qqId: number): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`qqbot-workspace:${qqId}`));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const isText = (v: unknown, max: number) => typeof v === 'string' && [...v].length <= max + 1;
function validItem(x: any, group: boolean): x is IndexItem {
  return !!x && typeof x === 'object' && typeof x.id === 'string' && (group ? MESSAGE_ID.test(x.id) : x.id.length > 0 && x.id.length <= 128)
    && typeof x.t === 'string' && !Number.isNaN(Date.parse(x.t)) && isText(x.question, QUESTION_MAX)
    && (x.answer === undefined || isText(x.answer, ANSWER_MAX))
    && Object.keys(x).every(k => ['id', 't', 'question', 'answer'].includes(k));
}
/** The object as sent or read back, or undefined when anything is off. */
export function parseMemberIndex(x: any): MemberIndex | undefined {
  if (!x || typeof x !== 'object' || x.v !== INDEX_VERSION || typeof x.qq !== 'string' || !/^[0-9a-f]{64}$/.test(x.qq) || typeof x.at !== 'string') return undefined;
  if (!Array.isArray(x.group) || !Array.isArray(x.private) || x.group.length > INDEX_LIMITS.group || x.private.length > INDEX_LIMITS.private) return undefined;
  if (!x.group.every((i: any) => validItem(i, true)) || !x.private.every((i: any) => validItem(i, false))) return undefined;
  return { v: x.v, qq: x.qq, at: x.at, group: x.group, private: x.private };
}

/** Where the public site shows a group message, and whether it does. */
export interface PublicView {
  /** source message id → entry id, for visible entries */
  entryOf(id: string): string | undefined;
  isPublic(id: string): boolean;
  entryUrl(entryId: string): string | undefined;
  qaUrl(id: string, text: string): string | undefined;
}
export function groupStatus(item: IndexItem, view: PublicView): MyQuestion {
  const entry = view.entryOf(item.id);
  const status: QuestionStatus = entry ? 'entry' : view.isPublic(item.id) ? 'public' : 'private_group';
  const url = entry ? view.entryUrl(entry) : status === 'public' ? view.qaUrl(item.id, item.question) : undefined;
  return { id: item.id, t: item.t, source: 'group', question: item.question, ...(item.answer !== undefined ? { answer: item.answer } : {}), status, ...(url ? { url } : {}) };
}
/** #228: the member's own group message, only while it is public (alone or in an entry), answered or not. */
export function ownPublic(group: IndexItem[], questionId: string, view: PublicView): boolean {
  return group.some(q => q.id === questionId && (!!view.entryOf(q.id) || view.isPublic(q.id)));
}

/**
 * The list "我的问答" shows. `group` are answered group questions (statuses already set), `own` the QQ
 * private turns, `web` the account's web turns. `sources` counts every source regardless of the filter.
 */
export function pageQuestions(group: MyQuestion[], own: MyQuestion[], web: MyQuestion[], page = 1, pageSize = 20, source?: MyQuestion['source']) {
  const all = [...group, ...own, ...web];
  const sources = Object.fromEntries(QUESTION_SOURCES.map(s => [s, all.filter(i => i.source === s).length])) as Record<MyQuestion['source'], number>;
  const items = all.filter(i => !source || i.source === source).sort((a, b) => b.t.localeCompare(a.t) || a.id.localeCompare(b.id));
  return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize, sources };
}
export const privateQuestion = (t: { id: string; t: string; question: string; answer?: string }): MyQuestion =>
  ({ id: t.id, t: t.t, source: 'private', question: cut(t.question, QUESTION_MAX), answer: cut(t.answer ?? '', ANSWER_MAX), status: 'only_you' });
export const webQuestion = (t: { id: string; time: string; question: string; answer: string; threadId?: string }): MyQuestion =>
  ({ id: t.id, t: t.time, source: 'web', question: cut(t.question, QUESTION_MAX), answer: cut(t.answer, ANSWER_MAX), status: 'only_you', ...(t.threadId ? { threadId: t.threadId } : {}) });

/** The fields "上次来之后" needs from a public entry; the origin and the Worker both pass their projection. */
export interface EntrySummary { createdAt: string; updatedAt: string; revisions?: unknown }

export async function seenAt(store: { sql: SqlDb }, userId: string): Promise<string | undefined> {
  const row = await store.sql.prepare('SELECT last_visit_at FROM users WHERE id=?').bind(userId).first<{ last_visit_at: string | null }>();
  return row?.last_visit_at ?? undefined;
}
export async function markSeen(store: { sql: SqlDb }, userId: string, at = new Date().toISOString()): Promise<void> {
  await store.sql.prepare('UPDATE users SET last_visit_at=? WHERE id=?').bind(at, userId).run();
}

const WEEK = 7 * 24 * 3600_000;
/** Since the last "seen" mark; a first visit looks back one week. */
export async function updatesSince<E extends EntrySummary>(store: { sql: SqlDb }, userId: string, entries: E[], weekly: unknown, now = Date.now()) {
  const since = (await seenAt(store, userId)) ?? new Date(now - WEEK).toISOString();
  const summary = ({ revisions: _r, ...e }: E) => e;
  const created = entries.filter(e => e.createdAt > since);
  const updated = entries.filter(e => e.createdAt <= since && e.updatedAt > since);
  return { since, newEntries: created.map(summary), updatedEntries: updated.map(summary), latestWeekly: weekly ?? null };
}

/** #228 withdrawal requests: the reads and the insert both sides share. Ownership is the caller's check. */
export type WithdrawalStatus = 'pending' | 'withdrawn' | 'rejected';
export const REASON_MAX = 200;
const QUESTION_ID = /^[0-9a-f]{24}$/;
/** The latest request per question of this account. */
export async function withdrawalStates(store: { sql: SqlDb }, userId: string): Promise<Map<string, WithdrawalStatus>> {
  const rows = await store.sql.prepare('SELECT question_id, status FROM withdrawal_requests WHERE user_id=? ORDER BY created_at, id').bind(userId).all<{ question_id: string; status: WithdrawalStatus }>();
  return new Map(rows.map(r => [r.question_id, r.status]));
}
/** What "我的问答" shows: an open or rejected request; a withdrawn question is simply not public any more. */
export const shownWithdrawal = (s: WithdrawalStatus | undefined): 'pending' | 'rejected' | null => s === 'pending' || s === 'rejected' ? s : null;

export type RequestResult = 'ok' | 'not_found' | 'already' | 'invalid';
/** `owns`: whether this is the member's own group message and public now, decided on the server. */
export async function insertWithdrawal(store: { sql: SqlDb }, userId: string, questionId: unknown, reason: unknown, owns: (questionId: string) => boolean | Promise<boolean>, now = new Date().toISOString()): Promise<RequestResult> {
  if (typeof questionId !== 'string' || !QUESTION_ID.test(questionId)) return 'invalid';
  if (reason !== undefined && reason !== null && (typeof reason !== 'string' || [...reason.trim()].length > REASON_MAX)) return 'invalid';
  const why = typeof reason === 'string' && reason.trim() ? reason.trim() : null;
  if (!(await owns(questionId))) return 'not_found';
  // At most one open request per question: the unique index decides, also between concurrent requests.
  try {
    await store.sql.prepare("INSERT INTO withdrawal_requests(id,user_id,question_id,reason,status,created_at) VALUES (?,?,?,?,'pending',?)").bind(crypto.randomUUID(), userId, questionId, why, now).run();
  } catch (e: any) {
    if (/UNIQUE/i.test(String(e?.message))) return 'already';
    throw e;
  }
  return 'ok';
}
