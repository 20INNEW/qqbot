import type { SqlDb } from '../db/sql.js';

/**
 * 有用/没用 on a web answer (#1204), stored in D1 `answer_feedback` (0058). #1200 and the group side (#1205) reuse the table.
 * One vote per (source, turn, voter); the vote can change once. Nothing here returns a user id, QQ id, group id or nickname.
 */
export const FEEDBACK_PATH = '/api/agent/feedback';
export const FEEDBACK_REASONS = ['inaccurate', 'off_target', 'slow', 'other'] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];
export type FeedbackVote = 'up' | 'down';
export interface Feedback { vote: FeedbackVote; reason: FeedbackReason | null; locked: boolean }
export const MAX_LOOKUP = 40;
const TURN_ID = /^[A-Za-z0-9_-]{8,80}$/;
export const validTurnId = (id: unknown): id is string => typeof id === 'string' && TURN_ID.test(id);

export function parseVote(body: unknown): { turnId: string; vote: FeedbackVote; reason: FeedbackReason | null } | undefined {
  if (!body || typeof body !== 'object') return;
  const b = body as Record<string, unknown>;
  if (!validTurnId(b.turnId) || (b.vote !== 'up' && b.vote !== 'down')) return;
  if (b.reason === undefined || b.reason === null) return { turnId: b.turnId, vote: b.vote, reason: null };
  if (b.vote !== 'down' || !(FEEDBACK_REASONS as readonly string[]).includes(b.reason as string)) return;
  return { turnId: b.turnId, vote: 'down', reason: b.reason as FeedbackReason };
}

/** The trace id for a web turn: its web_agent_turns row (0024), which exists only once the turn log was written. */
async function webTurn(sql: SqlDb, turnId: string, userId?: string): Promise<{ known: boolean; traceId: string | null; at?: string }> {
  const traced = await sql.prepare('SELECT id, at FROM web_agent_turns WHERE id=?').bind(turnId).first<{ id: string; at: string }>();
  if (traced) return { known: true, traceId: traced.id, at: traced.at };
  const own = userId ? await sql.prepare('SELECT 1 AS ok FROM agent_thread_turns WHERE user_id=? AND id=?').bind(userId, turnId).first<{ ok: number }>() : null;
  return { known: !!own, traceId: null };
}

const READ = 'SELECT vote, reason, changes FROM answer_feedback WHERE source=\'web\' AND turn_id=? AND voter=?';
const view = (r: { vote: FeedbackVote; reason: FeedbackReason | null; changes: number }): Feedback => ({ vote: r.vote, reason: r.reason, locked: r.changes >= 1 });

/** `turnAt`: when the turn was asked, for the Langfuse score's fixed timestamp. */
export type VoteResult = { status: 'ok'; feedback: Feedback; turnAt?: string } | { status: 'unknown_turn' } | { status: 'locked'; feedback: Feedback; turnAt?: string };

/** First vote inserts. The same vote again only updates the reason. The other vote is the one change; a second change is refused. */
export async function castVote(sql: SqlDb, who: { voter: string; viewer: 'guest' | 'account'; userId?: string }, vote: { turnId: string; vote: FeedbackVote; reason: FeedbackReason | null }, at: string): Promise<VoteResult> {
  const turn = await webTurn(sql, vote.turnId, who.userId);
  if (!turn.known) return { status: 'unknown_turn' };
  const written = await sql.prepare(`INSERT INTO answer_feedback (source, turn_id, voter, viewer, vote, reason, trace_id, changes, created_at, updated_at) VALUES ('web',?,?,?,?,?,?,0,?,?)
    ON CONFLICT(source, turn_id, voter) DO UPDATE SET vote=excluded.vote, reason=excluded.reason, changes=changes + (vote <> excluded.vote), updated_at=excluded.updated_at
    WHERE vote = excluded.vote OR changes = 0`)
    .bind(vote.turnId, who.voter, who.viewer, vote.vote, vote.reason, turn.traceId, at, at).run();
  const now = await sql.prepare(READ).bind(vote.turnId, who.voter).first<{ vote: FeedbackVote; reason: FeedbackReason | null; changes: number }>();
  if (!now) throw new Error('feedback not saved');
  const asked = turn.at ? { turnAt: turn.at } : {};
  return written.changes === 1 ? { status: 'ok', feedback: view(now), ...asked } : { status: 'locked', feedback: view(now), ...asked };
}

/** What this voter chose on these turns. Turns they did not vote on are absent. */
export async function myVotes(sql: SqlDb, voter: string, turnIds: string[]): Promise<Record<string, Feedback>> {
  const ids = [...new Set(turnIds.filter(validTurnId))].slice(0, MAX_LOOKUP);
  if (!ids.length) return {};
  const rows = await sql.prepare(`SELECT turn_id, vote, reason, changes FROM answer_feedback WHERE source='web' AND voter=? AND turn_id IN (${ids.map(() => '?').join(',')})`)
    .bind(voter, ...ids).all<{ turn_id: string; vote: FeedbackVote; reason: FeedbackReason | null; changes: number }>();
  return Object.fromEntries(rows.map(r => [r.turn_id, view(r)]));
}
