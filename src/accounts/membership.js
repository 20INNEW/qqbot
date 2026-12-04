// Group membership refresh (#324, #334). One copy for the bot and the staging scheduler Worker.
// No Node modules: the Worker bundles this file. `sql` is either the D1-shaped SqlDb from src/db/sql.ts
// or a native D1 binding; both have prepare/bind/first/all/batch, and only `all()` differs in shape.
// Nothing here logs. Callers log counts only, never a QQ id.

/** Every hour, members checked more than 12 hours ago, at most 30 a run, one lookup every 2 seconds. */
export const MEMBERSHIP_REFRESH = Object.freeze({ everyMs: 3600_000, staleAfterMs: 12 * 3600_000, perRun: 30, pauseMs: 2000 });

const iso = (ms) => new Date(ms).toISOString();
const rowsOf = (result) => (Array.isArray(result) ? result : Array.isArray(result?.results) ? result.results : []);

/**
 * The two statements that record one answer, for one batch. Losing membership adds a `membership_lost`
 * event for the bound account, read before the upsert changes the row.
 */
export function membershipStatements(sql, qqId, inGroup, nowMs) {
  const at = iso(nowMs);
  return [
    sql.prepare("INSERT INTO account_events(user_id,type,at) SELECT b.user_id, 'membership_lost', ? FROM qq_bindings b JOIN group_membership m ON m.qq_id = b.qq_id WHERE b.qq_id=? AND b.status='bound' AND m.in_group=1 AND ?=0")
      .bind(at, qqId, inGroup ? 1 : 0),
    sql.prepare("INSERT INTO group_membership VALUES (?,?,?) ON CONFLICT(qq_id) DO UPDATE SET in_group=excluded.in_group, checked_at=excluded.checked_at")
      .bind(qqId, inGroup ? 1 : 0, at),
  ];
}

/** Bound QQ ids last checked more than `maxAgeMs` ago, oldest first, at most `limit`. */
export async function staleMembers(sql, nowMs, maxAgeMs, limit) {
  const result = await sql.prepare("SELECT m.qq_id FROM group_membership m JOIN qq_bindings b ON b.qq_id = m.qq_id AND b.status = 'bound' WHERE m.checked_at < ? ORDER BY m.checked_at LIMIT ?")
    .bind(iso(nowMs - maxAgeMs), limit).all();
  return rowsOf(result).map((row) => Number(row.qq_id)).filter((id) => Number.isSafeInteger(id) && id > 0);
}

/**
 * Member of any of `groups`. `check(group, qqId)` answers true or false for one group and throws when
 * it cannot tell; a throw ends the lookup so the old record stays.
 */
export async function memberOfAny(groups, qqId, check) {
  for (const group of groups) if (await check(group, qqId)) return true;
  return false;
}

/**
 * One refresh run: look up each stale member, one at a time, and record the answer. A failed lookup or
 * write keeps the old record, so the member is picked again next run. Returns counts only.
 */
export async function refreshStaleMembers({ sql, isMember, now = Date.now, maxAgeMs = MEMBERSHIP_REFRESH.staleAfterMs, limit = MEMBERSHIP_REFRESH.perRun, pause = async () => {} }) {
  const ids = await staleMembers(sql, now(), maxAgeMs, limit);
  let checked = 0;
  let failed = 0;
  for (const [index, qqId] of ids.entries()) {
    if (index) await pause();
    try {
      const member = await isMember(qqId);
      await sql.batch(membershipStatements(sql, qqId, member === true, now()));
      checked++;
    } catch {
      failed++;
    }
  }
  return { listed: ids.length, checked, failed };
}
