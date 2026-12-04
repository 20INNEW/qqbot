import type { SqlDb } from '../db/sql.js';
import { getCounterCount, incrementCounterStmt, purgeWindowBeforeStmt, takeCounterStmt } from '../db/rate-counters.js';

/**
 * Quota and the in-flight lock for the Worker web agent (#326).
 * The upsert is the same statement as src/web-agent/chat.ts `take`: one conditional write, no transaction.
 * The lock replaces the origin's in-memory set, which does not exist across isolates.
 * Days follow Asia/Shanghai, the report calendar default (src/report-time.ts). The Worker does not load config.
 */
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
export const quotaDay = (ms: number) => DAY.format(ms);

export interface EdgeLimits { dailyLimit: number; guestDaily: number; guestPerIpDaily: number; timeoutMs: number }

const int = (raw: unknown, fallback: number, max: number, min = 0) => {
  const n = typeof raw === 'string' && raw !== '' ? Number(raw) : raw;
  return Number.isSafeInteger(n) && (n as number) >= min && (n as number) <= max ? n as number : fallback;
};

/** Defaults match webAgentLimits(). Env overrides are optional Worker vars, not secrets. */
export function edgeLimits(env: {
  WEB_AGENT_DAILY_LIMIT?: unknown;
  WEB_AGENT_GUEST_DAILY?: unknown;
  WEB_AGENT_GUEST_IP_DAILY?: unknown;
  WEB_AGENT_TIMEOUT_MS?: unknown;
} = {}): EdgeLimits {
  return {
    dailyLimit: int(env.WEB_AGENT_DAILY_LIMIT, 20, 1000, 1),
    guestDaily: int(env.WEB_AGENT_GUEST_DAILY, 200, 100_000, 0),
    guestPerIpDaily: int(env.WEB_AGENT_GUEST_IP_DAILY, 10, 1000, 1),
    timeoutMs: int(env.WEB_AGENT_TIMEOUT_MS, 120_000, 600_000, 1),
  };
}

const GUEST = '(SELECT count FROM rate_counters WHERE namespace=? AND subject=? AND window=?)';
const COUNTER_TTL_MS = 9 * 24 * 3600_000;

async function guestCounts(sql: SqlDb, today: string, guestKey: string): Promise<[number, number]> {
  const r = await sql.prepare(`SELECT ${GUEST} AS g, ${GUEST} AS i`).bind('web_guest:global', '-', today, 'web_guest:ip', guestKey, today).first<{ g: number | null; i: number | null }>();
  return [r?.g ?? 0, r?.i ?? 0];
}

export async function quotaRemaining(sql: SqlDb, viewer: { userId: string } | { guestKey: string }, limits: EdgeLimits, now: number): Promise<number> {
  const today = quotaDay(now);
  if ('guestKey' in viewer) {
    const [global, ip] = await guestCounts(sql, today, viewer.guestKey);
    return global >= limits.guestDaily || ip >= limits.guestPerIpDaily ? 0 : 1;
  }
  const used = await getCounterCount(sql, { namespace: 'web_agent', subject: viewer.userId, window: today });
  return Math.max(0, limits.dailyLimit - used);
}

export const GUEST_COUNTER_RETENTION_DAYS = 8;

/** False when the daily cap is already spent. A counted request stays counted if the answer is later interrupted. */
export async function takeQuota(sql: SqlDb, viewer: { userId: string } | { guestKey: string }, limits: EdgeLimits, now: number): Promise<boolean> {
  const today = quotaDay(now), old = quotaDay(now - GUEST_COUNTER_RETENTION_DAYS * 24 * 3600_000), expiresAt = now + COUNTER_TTL_MS;
  if ('guestKey' in viewer) {
    const [global, ip] = await guestCounts(sql, today, viewer.guestKey);
    if (global >= limits.guestDaily || ip >= limits.guestPerIpDaily) return false;
    await sql.batch([
      incrementCounterStmt(sql, { namespace: 'web_guest:global', subject: '-', window: today, expiresAt }),
      incrementCounterStmt(sql, { namespace: 'web_guest:ip', subject: viewer.guestKey, window: today, expiresAt }),
      purgeWindowBeforeStmt(sql, 'web_guest:global', old),
      purgeWindowBeforeStmt(sql, 'web_guest:ip', old),
    ]);
    return true;
  }
  if (limits.dailyLimit <= 0) return false;
  const taken = await takeCounterStmt(sql, { namespace: 'web_agent', subject: viewer.userId, window: today, limit: limits.dailyLimit, expiresAt }).run();
  if (taken.changes !== 1) return false;
  await purgeWindowBeforeStmt(sql, 'web_agent', old).run();
  return true;
}

const CLAIM = `INSERT INTO web_agent_locks(holder, version, expires_at, turn_id, started_at) VALUES (?, 1, ?, ?, ?)
  ON CONFLICT(holder) DO UPDATE SET version = web_agent_locks.version + 1, expires_at = excluded.expires_at, turn_id = excluded.turn_id, started_at = excluded.started_at
  WHERE web_agent_locks.expires_at <= ?
  RETURNING version`;
/** What a stopped lock's expires_at is set to: already expired, and recognisable, so the row (and its version) stays. */
export const STOPPED_AT = '1970-01-01T00:00:00.000Z';
// A stopped row keeps its version for an hour (longer than any turn), so the stopped turn's late heartbeat or
// release can never match a version a later claim reuses. Other expired rows go as before.
const SWEEP = `DELETE FROM web_agent_locks WHERE expires_at <= ? AND holder != ?
  AND (expires_at != '${STOPPED_AT}' OR started_at IS NULL OR started_at <= ?)`;

/**
 * A held lock expires this long after its last heartbeat (#1331). The request renews it every LOCK_BEAT_MS while it
 * runs, so a request that vanished (refresh, dropped connection, recycled isolate) frees the asker within
 * LOCK_TTL_MS instead of after the whole model timeout.
 */
export const LOCK_TTL_MS = 20_000;
export const LOCK_BEAT_MS = 7_000;

/**
 * One turn at a time. A live row is left alone, so a second tab gets no version.
 * An expired row is updated in place: the version keeps climbing, and the old request's
 * release cannot delete the new holder's row. `turn` names the turn for POST /api/agent/stop.
 */
export async function claimLock(sql: SqlDb, holder: string, now: number, ttlMs: number, turn?: { id: string; at: string }): Promise<number | undefined> {
  const expires = new Date(now + ttlMs).toISOString();
  const nowIso = new Date(now).toISOString();
  const row = await sql.prepare(CLAIM).bind(holder, expires, turn?.id ?? null, turn?.at ?? null, nowIso).first<{ version: number }>();
  if (!row) return;
  await sql.prepare(SWEEP).bind(nowIso, holder, new Date(now - 3_600_000).toISOString()).run();
  return row.version;
}

/** Heartbeat. False when the row is gone or taken over: the turn lost its lock and must stop. */
export async function renewLock(sql: SqlDb, holder: string, version: number, now: number, ttlMs: number): Promise<boolean> {
  const r = await sql.prepare(`UPDATE web_agent_locks SET expires_at=? WHERE holder=? AND version=? AND expires_at != '${STOPPED_AT}'`).bind(new Date(now + ttlMs).toISOString(), holder, version).run();
  return r.changes === 1;
}

/** Deletes only the version this request claimed, so a stolen lock is left for the new holder. A stopped row is kept: it carries the version. */
export async function releaseLock(sql: SqlDb, holder: string, version: number): Promise<void> {
  await sql.prepare(`DELETE FROM web_agent_locks WHERE holder=? AND version=? AND expires_at != '${STOPPED_AT}'`).bind(holder, version).run();
}

/**
 * The stop button: expires the lock of the turn named `turnId` and returns that turn. The row stays with its version
 * (the next claim counts on from it), so the stopped turn's heartbeat and release cannot touch a later lock. A turn
 * id that is not the one holding the lock, or a lock already stopped or expired, stops nothing. Without `turnId` the
 * holder's live lock goes: only for an account, whose holder is theirs alone (a visitor's is shared per IP).
 */
export async function stopLock(sql: SqlDb, holder: string, turnId: string | undefined, now: number): Promise<{ turnId: string | null; startedAt: string | null } | undefined> {
  const row = await sql.prepare(`UPDATE web_agent_locks SET expires_at=? WHERE holder=? ${turnId ? 'AND turn_id=?' : ''} AND expires_at > ? RETURNING turn_id, started_at`)
    .bind(STOPPED_AT, holder, ...(turnId ? [turnId] : []), new Date(now).toISOString()).first<{ turn_id: string | null; started_at: string | null }>();
  return row ? { turnId: row.turn_id, startedAt: row.started_at } : undefined;
}

export const LOCK_SQL = { claim: CLAIM, sweep: SWEEP };
