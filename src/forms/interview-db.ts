/**
 * Interview rows on the D1-shaped SQL interface (#540). The local file store stays synchronous;
 * this is what runs once `dashboard.forms.storage` is "d1", on node, on D1, and over the internal
 * endpoint. Statements are conditional or unique-indexed: D1 has no interactive transaction.
 * A concurrent pair of different submissions can both pass the daily count; the request hash cannot
 * be inserted twice.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { SqlDb } from '../db/sql.js';
import { HELD_REASONS, heldDraft, parsePublished, validDraft, type Draft, type PublicInterview } from './interview-shape.js';

export const D1_INTERVIEW_FILE = '/qqbot-d1-interviews';

export type InterviewRow = { id: string; scope: string; owner: number; raw: string; state: string; reason: string; created: number; public: string | null };

const INSERT_NEW = `INSERT INTO interview_submissions (id, request, scope, owner, raw, state, reason, created, public)
SELECT ?, ?, ?, ?, ?, 'pending', 'processing', ?, NULL
WHERE NOT EXISTS (SELECT 1 FROM interview_submissions WHERE request = ?)
  AND (SELECT count(*) FROM interview_submissions WHERE owner = ? AND created > ?) < 3`;

const STATUS_COLS = `id, state, reason, review_deadline AS deadline`;

export async function beginInterview(sql: SqlDb, scope: string, owner: number, message: string, raw: string, now = Date.now()): Promise<{ row: InterviewRow; fresh: boolean }> {
  const request = createHash('sha256').update(JSON.stringify([scope, message])).digest('hex');
  const id = randomUUID();
  const inserted = await sql.prepare(INSERT_NEW).bind(id, request, scope, owner, raw, now, request, owner, now - 86400000).run();
  if (inserted.changes === 1) return { fresh: true, row: { id, scope, owner, raw, state: 'pending', reason: 'processing', created: now, public: null } };
  const old = await sql.prepare('SELECT id, scope, owner, raw, state, reason, created, public FROM interview_submissions WHERE request = ?').bind(request).first<InterviewRow>();
  if (old) return { row: old, fresh: false };
  throw Error('rate');
}

export async function finishInterview(sql: SqlDb, id: string, draft: Draft | null, reason: string): Promise<void> {
  if (draft && !validDraft(draft)) throw Error('invalid projection');
  const published = draft ? JSON.stringify({ ...draft, id, publishedAt: new Date().toISOString() }) : null;
  await sql.prepare("UPDATE interview_submissions SET state = ?, reason = ?, public = ?, review_token = NULL, review_deadline = NULL WHERE id = ? AND state = 'pending'")
    .bind(draft ? 'published' : 'hidden', reason, published, id).run();
}

/** HELD_REASONS as an SQL list: constants, never input. */
const HELD_SQL = HELD_REASONS.map(reason => `'${reason}'`).join(', ');

/** Hidden, keeping the draft (no id, no publishedAt) for a global admin. Only a pending row moves. */
export async function holdInterview(sql: SqlDb, id: string, draft: Draft, reason: string): Promise<void> {
  if (!validDraft(draft) || !HELD_REASONS.includes(reason)) throw Error('invalid hold');
  await sql.prepare("UPDATE interview_submissions SET state = 'hidden', reason = ?, public = ?, review_token = NULL, review_deadline = NULL WHERE id = ? AND state = 'pending'")
    .bind(reason, JSON.stringify(draft), id).run();
}

/** A held row's reason and kept draft, or undefined for any other row (published, rejected, withdrawn). */
export async function heldInterview(sql: SqlDb, id: string): Promise<{ reason: string; draft: Draft } | undefined> {
  const row = await sql.prepare(`SELECT reason, public FROM interview_submissions WHERE id = ? AND state = 'hidden' AND reason IN (${HELD_SQL})`).bind(id).first<{ reason: string; public: string | null }>();
  const draft = heldDraft(row?.public);
  return row && draft ? { reason: String(row.reason), draft } : undefined;
}

/**
 * Publishes a held row once. D1 has no interactive transaction: the UPDATE repeats the held condition, so a
 * withdrawal or an admin hide that lands between the read and the write leaves it unpublished.
 */
export async function approveInterview(sql: SqlDb, id: string): Promise<boolean> {
  const row = await sql.prepare(`SELECT public FROM interview_submissions WHERE id = ? AND state = 'hidden' AND reason IN (${HELD_SQL})`).bind(id).first<{ public: string | null }>();
  const draft = heldDraft(row?.public);
  if (!draft) return false;
  const published = JSON.stringify({ ...draft, id, publishedAt: new Date().toISOString() });
  const r = await sql.prepare(`UPDATE interview_submissions SET state = 'published', reason = 'approved_by_admin', public = ?, review_token = NULL, review_deadline = NULL WHERE id = ? AND state = 'hidden' AND reason IN (${HELD_SQL})`)
    .bind(published, id).run();
  return r.changes > 0;
}

export async function interviewPending(sql: SqlDb, id: string): Promise<boolean> {
  const row = await sql.prepare('SELECT state FROM interview_submissions WHERE id = ?').bind(id).first<{ state: string }>();
  return row?.state === 'pending';
}

export async function claimInterviewReview(sql: SqlDb, id: string, token: string, deadline: number): Promise<boolean> {
  const r = await sql.prepare(
    "UPDATE interview_submissions SET review_token = ?, review_deadline = ? WHERE id = ? AND state = 'pending' AND review_token IS NULL",
  ).bind(token, deadline, id).run();
  return r.changes === 1;
}

export async function releaseInterviewReview(sql: SqlDb, id: string, token: string): Promise<void> {
  await sql.prepare('UPDATE interview_submissions SET review_token = NULL, review_deadline = NULL WHERE id = ? AND review_token = ?').bind(id, token).run();
}

function withLease<T extends { state: string; reason: string; deadline: number | null }>(row: T, now = Date.now()) {
  if (row.state !== 'pending') return { id: (row as T & { id: string }).id, state: row.state, reason: row.reason };
  return { id: (row as T & { id: string }).id, state: row.state, reason: row.deadline !== null && Number(row.deadline) > now ? 'processing' : 'review_interrupted' };
}

export async function interviewStatuses(sql: SqlDb, scope: string, owner: number, admin = false) {
  const rows = admin
    ? await sql.prepare(`SELECT ${STATUS_COLS} FROM interview_submissions ORDER BY created DESC LIMIT 100`).all<{ id: string; state: string; reason: string; deadline: number | null }>()
    : await sql.prepare(`SELECT ${STATUS_COLS} FROM interview_submissions WHERE scope = ? AND owner = ? ORDER BY created DESC LIMIT 100`).bind(scope, owner).all<{ id: string; state: string; reason: string; deadline: number | null }>();
  return rows.map(row => withLease(row));
}

export async function hideInterview(sql: SqlDb, id: string, scope: string, owner: number, admin = false): Promise<boolean> {
  const r = admin
    ? await sql.prepare("UPDATE interview_submissions SET state = 'withdrawn', reason = 'withdrawn', public = NULL, review_token = NULL, review_deadline = NULL WHERE id = ?").bind(id).run()
    : await sql.prepare("UPDATE interview_submissions SET state = 'withdrawn', reason = 'withdrawn', public = NULL, review_token = NULL, review_deadline = NULL WHERE id = ? AND scope = ? AND owner = ?").bind(id, scope, owner).run();
  return r.changes > 0;
}

export async function publicInterviews(sql: SqlDb): Promise<PublicInterview[]> {
  const rows = await sql.prepare("SELECT public FROM interview_submissions WHERE state = 'published' ORDER BY created DESC").all<{ public: string | null }>();
  return rows.flatMap(row => { const item = row.public ? parsePublished(String(row.public)) : undefined; return item ? [item] : []; });
}

/** Who owns each published interview: contributor points (#741). */
export async function publishedInterviewOwners(sql: SqlDb): Promise<{ id: string; owner: number }[]> {
  const rows = await sql.prepare("SELECT id, owner FROM interview_submissions WHERE state = 'published'").all<{ id: string; owner: number }>();
  return rows.map(r => ({ id: String(r.id), owner: Number(r.owner) }));
}

/** Origin-side handle once the switch is on. `file` is only the in-process cancellation key. */
export class D1InterviewStore {
  readonly file = D1_INTERVIEW_FILE;
  constructor(private readonly sql: SqlDb) {}
  begin(scope: string, owner: number, message: string, raw: string, now = Date.now()) { return beginInterview(this.sql, scope, owner, message, raw, now); }
  finish(id: string, draft: Draft | null, reason: string) { return finishInterview(this.sql, id, draft, reason); }
  hold(id: string, draft: Draft, reason: string) { return holdInterview(this.sql, id, draft, reason); }
  approve(id: string) { return approveInterview(this.sql, id); }
  held(id: string) { return heldInterview(this.sql, id); }
  pending(id: string) { return interviewPending(this.sql, id); }
  claimReview(id: string, token: string, deadline: number) { return claimInterviewReview(this.sql, id, token, deadline); }
  releaseReview(id: string, token: string) { return releaseInterviewReview(this.sql, id, token); }
  statuses(scope: string, owner: number, admin = false) { return interviewStatuses(this.sql, scope, owner, admin); }
  hide(id: string, scope: string, owner: number, admin = false) { return hideInterview(this.sql, id, scope, owner, admin); }
  publicItems() { return publicInterviews(this.sql); }
  publishedOwners() { return publishedInterviewOwners(this.sql); }
}

/** Published entries for interview links, read by the Worker on its own D1 binding. Not a form-table statement. */
export async function publishedEntriesForInterviews(sql: SqlDb): Promise<{ id: string; title: string; conclusion: string; points: string[]; type: string }[]> {
  const rows = await sql.prepare("SELECT id, title, conclusion, points, type FROM entries WHERE status = 'published'").all<{ id: string; title: string; conclusion: string; points: string; type: string }>();
  return rows.flatMap(row => {
    try {
      const points = JSON.parse(row.points);
      if (!Array.isArray(points) || points.some(p => typeof p !== 'string')) return [];
      return [{ id: row.id, title: row.title, conclusion: row.conclusion, points, type: row.type }];
    } catch { return []; }
  });
}
