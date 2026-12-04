import type { AccountDb } from './account-db.js';
import type { SqlStatement } from '../db/sql.js';

/**
 * Per-account level display (#741): whether the badge is hidden on public pages, and the highest rank the
 * workspace has already congratulated. No row means shown and nothing seen beyond rank 1.
 */
export interface LevelDisplay { hidden: boolean; seenRank: number }

export async function readLevelDisplay(store: AccountDb, userId: string): Promise<LevelDisplay> {
  const row = await store.sql.prepare('SELECT level_hidden, seen_rank FROM contributor_profiles WHERE account_id=?').bind(userId).first<{ level_hidden: number; seen_rank: number }>();
  return { hidden: row?.level_hidden === 1, seenRank: Math.max(1, row?.seen_rank ?? 1) };
}

/** The statement behind setLevelHidden, for a batch that must apply with it (#815: the Worker's copy of the label). */
export function levelHiddenStatement(store: AccountDb, userId: string, hidden: boolean, now = new Date().toISOString()): SqlStatement {
  return store.sql.prepare(`INSERT INTO contributor_profiles(account_id, level_hidden, seen_rank, updated_at) VALUES (?,?,1,?)
    ON CONFLICT(account_id) DO UPDATE SET level_hidden=excluded.level_hidden, seen_rank=max(contributor_profiles.seen_rank, 1), updated_at=excluded.updated_at`).bind(userId, hidden ? 1 : 0, now);
}

export async function setLevelHidden(store: AccountDb, userId: string, hidden: boolean, now = new Date().toISOString()): Promise<void> {
  await levelHiddenStatement(store, userId, hidden, now).run();
}

/** Remember that the workspace showed this rank. Never lowers it. */
export async function markRankSeen(store: AccountDb, userId: string, rank: number, now = new Date().toISOString()): Promise<void> {
  await store.sql.prepare(`INSERT INTO contributor_profiles(account_id, level_hidden, seen_rank, updated_at) VALUES (?,0,?,?)
    ON CONFLICT(account_id) DO UPDATE SET seen_rank=max(contributor_profiles.seen_rank, excluded.seen_rank), updated_at=excluded.updated_at`).bind(userId, rank, now).run();
}

/** QQ ids of everyone who hid their level and still has a live binding. Stays on the server. */
export async function hiddenLevelQqIds(store: AccountDb): Promise<number[]> {
  // CROSS JOIN keeps contributor_profiles outside: the few people who hid it, through the partial index.
  const rows = await store.sql.prepare(`SELECT qq_bindings.qq_id FROM contributor_profiles
    CROSS JOIN qq_bindings ON qq_bindings.user_id = contributor_profiles.account_id AND qq_bindings.status = 'bound' WHERE contributor_profiles.level_hidden = 1`)
    .all<{ qq_id: number }>();
  return rows.map(r => r.qq_id);
}
