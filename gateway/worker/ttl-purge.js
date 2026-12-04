// #1769: bounded indexed periodic cleanup (LIMIT 500) for expired user_sessions and github_repo_cache rows.
// Pure JS with no .ts imports so gateway's plain `node --test` runs without a TypeScript loader.

export const TTL_PURGE_LIMIT = 500;

const isMissingTable = (error) => /no such table/i.test(String(error?.message ?? error));
const changesOf = (result) => Number(result?.meta?.changes ?? result?.changes ?? 0);

/** Deletes up to `limit` expired user_sessions rows using user_sessions_expires(expires_at). Active rows stay untouched. */
export async function purgeExpiredSessions(env, now = Date.now(), limit = TTL_PURGE_LIMIT) {
  if (!env?.DB) return 0;
  try {
    const res = await env.DB.prepare(
      "DELETE FROM user_sessions WHERE rowid IN (SELECT rowid FROM user_sessions WHERE expires_at <= ? LIMIT ?)",
    ).bind(new Date(now).toISOString(), limit).run();
    return changesOf(res);
  } catch (error) {
    if (isMissingTable(error)) return 0;
    throw error;
  }
}

/** Deletes up to `limit` expired github_repo_cache rows using github_repo_cache_expires(expires_at). Active rows stay untouched. */
export async function purgeExpiredGithubRepoCache(env, now = Date.now(), limit = TTL_PURGE_LIMIT) {
  if (!env?.DB) return 0;
  try {
    const res = await env.DB.prepare(
      "DELETE FROM github_repo_cache WHERE rowid IN (SELECT rowid FROM github_repo_cache WHERE expires_at <= ? LIMIT ?)",
    ).bind(now, limit).run();
    return changesOf(res);
  } catch (error) {
    if (isMissingTable(error)) return 0;
    throw error;
  }
}

/** Runs both bounded TTL cleanups for the gateway cron (`*\/10 * * * *`). */
export async function purgeExpiredD1(env, now = Date.now(), limit = TTL_PURGE_LIMIT) {
  const sessions = await purgeExpiredSessions(env, now, limit);
  const githubRepoCache = await purgeExpiredGithubRepoCache(env, now, limit);
  return { sessions, githubRepoCache };
}
