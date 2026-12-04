import type { SqlDb, SqlStatement } from './sql.js';

export type ProjectionDomain = 'messages' | 'entries' | 'topics' | 'reports' | 'meta';

export const PROJECTION_DOMAINS: readonly ProjectionDomain[] = ['messages', 'entries', 'topics', 'reports', 'meta'];

export const BUMP_PROJECTION_REVISION_SQL =
  'INSERT INTO projection_revisions(domain, n, updated_at) VALUES (?, 1, ?) ON CONFLICT(domain) DO UPDATE SET n = n + 1, updated_at = excluded.updated_at';

/** Statement spec ({ sql, params }) for /api/internal/entries-sql or D1 runBatch callers. */
export function bumpProjectionRevisionStmt(domain: ProjectionDomain, now = new Date().toISOString()): { sql: string; params: [ProjectionDomain, string] } {
  return { sql: BUMP_PROJECTION_REVISION_SQL, params: [domain, now] };
}

/** Bound SqlStatement for appending to sql.batch([...]). */
export function bumpProjectionRevision(sql: SqlDb, domain: ProjectionDomain, now = new Date().toISOString()): SqlStatement {
  return sql.prepare(BUMP_PROJECTION_REVISION_SQL).bind(domain, now);
}
