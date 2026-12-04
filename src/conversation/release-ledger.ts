/**
 * Release-announcement ledger on D1 (#330). One row per release id and group. `sent` is already
 * delivered. `sending`, a hash mismatch, or any other existing row is held: it is not a retry.
 * The copy script stores the original file bytes in `body`, so an export writes the same file.
 */
import { createHash } from 'node:crypto';
import type { SqlDb } from '../db/sql.js';

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;

export interface ReleaseIdentity { releaseId: string; groupId: number; textHash: string }
export interface ReleaseRow {
  key: string;
  release_id: string;
  group_id: number;
  status: string;
  text_hash: string;
  commit_sha: string;
  attempted_at: string;
  message_id: string | null;
  sent_at: string | null;
  body: string;
}
export type ReleaseDisposition = 'absent' | 'sent' | 'held';

export function releaseKey(releaseId: string, groupId: number): string {
  return createHash('sha256').update(JSON.stringify([releaseId, groupId])).digest('hex');
}

/**
 * What the sender may do with an existing row. Only a missing row has never been attempted.
 * A sent row with the same id, group and text hash is already delivered. Everything else stays
 * held, including `sending`: a crash after the intent was written is not a retry.
 */
export function releaseDisposition(row: { status: string; releaseId: string; groupId: number; textHash: string } | null, expected: ReleaseIdentity): ReleaseDisposition {
  if (!row) return 'absent';
  if (row.status === 'sent' && row.releaseId === expected.releaseId && row.groupId === expected.groupId && row.textHash === expected.textHash) return 'sent';
  return 'held';
}

export const mayAttemptRelease = (disposition: ReleaseDisposition) => disposition === 'absent';

export function parseReleaseFile(name: string, raw: string): ReleaseRow {
  if (!/^[a-f0-9]{64}\.json$/.test(name)) throw new Error('release ledger name is not a key');
  const key = name.slice(0, -5);
  let parsed: any;
  try { parsed = JSON.parse(raw); } catch { throw new Error(`release ledger ${key} is not json`); }
  const releaseId = parsed?.releaseId;
  const groupId = parsed?.groupId;
  if (typeof releaseId !== 'string' || !ID_RE.test(releaseId)) throw new Error(`release ledger ${key} has no id`);
  if (!Number.isSafeInteger(groupId) || groupId <= 0) throw new Error(`release ledger ${key} has no group`);
  if (releaseKey(releaseId, groupId) !== key) throw new Error(`release ledger ${key} does not match its id`);
  if (parsed.version !== 1) throw new Error(`release ledger ${key} has an unknown version`);
  const status = parsed.status;
  if (status !== 'sending' && status !== 'sent') throw new Error(`release ledger ${key} is not a held record`);
  if (typeof parsed.textHash !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.textHash)) throw new Error(`release ledger ${key} has no text hash`);
  if (typeof parsed.commit !== 'string' || !parsed.commit || parsed.commit.length > 128) throw new Error(`release ledger ${key} has no commit`);
  if (typeof parsed.attemptedAt !== 'string' || !Number.isFinite(Date.parse(parsed.attemptedAt))) throw new Error(`release ledger ${key} has no attempt time`);
  let messageId: string | null = null;
  if (parsed.messageId !== undefined && parsed.messageId !== null) {
    if ((typeof parsed.messageId !== 'string' && typeof parsed.messageId !== 'number') || !String(parsed.messageId).trim()) throw new Error(`release ledger ${key} has a bad message id`);
    messageId = String(parsed.messageId);
  }
  const sentAt = typeof parsed.sentAt === 'string' ? parsed.sentAt : null;
  if (status === 'sent' && !messageId) throw new Error(`release ledger ${key} is sent without a message id`);
  if (status === 'sent' && (!sentAt || !Number.isFinite(Date.parse(sentAt)))) throw new Error(`release ledger ${key} is sent without a time`);
  return {
    key, release_id: releaseId, group_id: groupId, status, text_hash: parsed.textHash, commit_sha: parsed.commit,
    attempted_at: parsed.attemptedAt, message_id: messageId, sent_at: sentAt, body: raw,
  };
}

export async function readRelease(sql: SqlDb, releaseId: string, groupId: number): Promise<ReleaseRow | null> {
  return sql.prepare('SELECT key, release_id, group_id, status, text_hash, commit_sha, attempted_at, message_id, sent_at, body FROM release_ledger WHERE release_id=? AND group_id=?')
    .bind(releaseId, groupId).first<ReleaseRow>();
}

export function dispositionOf(row: ReleaseRow | null, expected: ReleaseIdentity): ReleaseDisposition {
  if (!row) return releaseDisposition(null, expected);
  return releaseDisposition({ status: row.status, releaseId: row.release_id, groupId: row.group_id, textHash: row.text_hash }, expected);
}
