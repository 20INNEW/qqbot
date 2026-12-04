import type { SqlDb } from '../db/sql.js';
import type { RepoSnapshotStore } from './github-repo.js';

/**
 * #1693: one hour, the same window as GitHub's anonymous REST quota. A follow-up and any other
 * isolate reuse the snapshot; a push shows up after the hour.
 */
export const GITHUB_REPO_CACHE_TTL_MS = 60 * 60_000;

/**
 * #1707: the fixed-path raw probe has no commit sha. Keep that success, or the rate-limit failure,
 * only briefly, the same length as the isolate memory cache, not the hour snapshot.
 */
export const GITHUB_REPO_PROBE_TTL_MS = 5 * 60_000;

const SHA = /^[0-9a-f]{40}$/;
/** Not a commit. The row is addressed by the probe key; get() looks up owner/repo and never sees it. */
const PROBE_SHA = '0000000000000000000000000000000000000000';

/** Lead-in of a raw-probe success, or of the rate-limit failure. Must match github-repo.ts. */
function isRawProbeText(text: string): boolean {
  return text.startsWith('已读取公开仓库') || text.startsWith('（GitHub 匿名接口限流了');
}

/**
 * owner/repo is already up to 201 characters, the column's maximum, so a suffix would not fit.
 * A key that does not start with an owner name cannot collide with the hour snapshot's owner/repo.
 */
async function probeStorageKey(repo: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(repo));
  let hex = '';
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0');
  return `.probe/${hex.slice(0, 40)}`;
}

/**
 * D1 `github_repo_cache` (migration 0084) behind the reader's store. A missing table is a miss:
 * the read still goes to GitHub, and the migration-behind alert is the signal that the table is absent.
 * Reads ignore expired rows. A write drops this repo's expired rows (the index is repo, expires_at).
 */
export function githubRepoStore(sql: SqlDb): RepoSnapshotStore {
  return {
    async get(repo, now) {
      try {
        const row = await sql.prepare(
          'SELECT sha, body FROM github_repo_cache WHERE repo = ? AND expires_at > ? ORDER BY expires_at DESC LIMIT 1',
        ).bind(repo, now).first<{ sha: string; body: string }>();
        if (!row || typeof row.sha !== 'string' || typeof row.body !== 'string') return null;
        return { sha: row.sha, text: row.body };
      } catch {
        return null;
      }
    },
    async put(repo, sha, text, now) {
      if (!SHA.test(sha) || repo.length > 201 || text.length > 90_000) return;
      try {
        await sql.prepare('DELETE FROM github_repo_cache WHERE repo = ? AND expires_at <= ?').bind(repo, now).run();
        await sql.prepare(
          `INSERT INTO github_repo_cache (repo, sha, body, expires_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (repo, sha) DO UPDATE SET body = excluded.body, expires_at = excluded.expires_at`,
        ).bind(repo, sha, text, now + GITHUB_REPO_CACHE_TTL_MS).run();
      } catch {
        // 0084 not applied yet. The answer is already in hand; the next deploy's migration check reports it.
      }
    },
    async getRawProbe(repo, now) {
      try {
        const row = await sql.prepare(
          'SELECT sha, body FROM github_repo_cache WHERE repo = ? AND expires_at > ? ORDER BY expires_at DESC LIMIT 1',
        ).bind(await probeStorageKey(repo), now).first<{ sha: string; body: string }>();
        if (!row || row.sha !== PROBE_SHA || typeof row.body !== 'string' || !isRawProbeText(row.body)) return null;
        return row.body;
      } catch {
        return null;
      }
    },
    async putRawProbe(repo, text, now) {
      if (repo.length > 201 || text.length > 90_000 || !isRawProbeText(text)) return;
      try {
        const key = await probeStorageKey(repo);
        await sql.prepare('DELETE FROM github_repo_cache WHERE repo = ? AND expires_at <= ?').bind(key, now).run();
        await sql.prepare(
          `INSERT INTO github_repo_cache (repo, sha, body, expires_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (repo, sha) DO UPDATE SET body = excluded.body, expires_at = excluded.expires_at`,
        ).bind(key, PROBE_SHA, text, now + GITHUB_REPO_PROBE_TTL_MS).run();
      } catch {
        // 0084 not applied yet. The answer is already in hand.
      }
    },
  };
}
