/**
 * The bot's rate limiter (guard.checkRate). One implementation, separate
 * instances: the process for the bot, the routing object for the group DO.
 * A rejected request consumes neither quota. commit/cancel let a failed
 * handoff retry without spending the slot.
 */

export const USER_WINDOW_MS = 60_000;
export const SCOPE_WINDOW_MS = 3_600_000;

/** Matches config.json. The host sends the live values; this is the fallback. */
export const DEFAULT_RATE_LIMIT = Object.freeze({ perUserPerMin: 5, globalPerHour: 30, maxQuestionLen: 500 });

export function createRateLimiter() {
  const userHits = new Map();
  const scopeHits = new Map();
  let lastSweep = 0;

  function sweep(now) {
    if (now - lastSweep < USER_WINDOW_MS) return;
    lastSweep = now;
    for (const [key, hits] of userHits) if (!(now - hits.at(-1) < USER_WINDOW_MS)) userHits.delete(key);
    for (const [key, hits] of scopeHits) if (!(now - hits.at(-1) < SCOPE_WINDOW_MS)) scopeHits.delete(key);
  }

  function lists(userId, scope, now) {
    sweep(now);
    const key = `${scope}:${userId}`;
    const user = (userHits.get(key) ?? []).filter((t) => now - t < USER_WINDOW_MS);
    const scopeList = (scopeHits.get(scope) ?? []).filter((t) => now - t < SCOPE_WINDOW_MS);
    return { key, user, scopeList };
  }

  function peek(userId, isAdmin, scope, now, limits) {
    if (isAdmin) return { ok: true };
    const { user, scopeList } = lists(userId, scope, now);
    if (user.length >= limits.perUserPerMin) return { ok: false, reason: "user_rate_limited" };
    if (scopeList.length >= limits.globalPerHour) return { ok: false, reason: "global_rate_limited" };
    return { ok: true };
  }

  function commit(userId, isAdmin, scope, now) {
    if (isAdmin) return;
    const { key, user, scopeList } = lists(userId, scope, now);
    user.push(now);
    scopeList.push(now);
    userHits.set(key, user);
    scopeHits.set(scope, scopeList);
  }

  function cancel(userId, isAdmin, scope, now) {
    if (isAdmin) return;
    const key = `${scope}:${userId}`;
    const drop = (list) => {
      if (!list) return list;
      const index = list.indexOf(now);
      if (index >= 0) list.splice(index, 1);
      return list;
    };
    const user = drop(userHits.get(key));
    if (user && !user.length) userHits.delete(key);
    const scopeList = drop(scopeHits.get(scope));
    if (scopeList && !scopeList.length) scopeHits.delete(scope);
  }

  function check(userId, isAdmin, scope, now, limits) {
    const verdict = peek(userId, isAdmin, scope, now, limits);
    if (verdict.ok) commit(userId, isAdmin, scope, now);
    return verdict;
  }

  return {
    peek,
    commit,
    cancel,
    check,
    stats() { return { users: userHits.size, scopes: scopeHits.size }; },
  };
}
