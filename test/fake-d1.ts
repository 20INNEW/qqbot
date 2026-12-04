import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { D1Like, D1StatementLike } from '../src/db/sql.js';

/**
 * A stand-in for Cloudflare's D1 binding over node:sqlite, returning D1's result shapes
 * (`first` → row or null, `all` → { results }, `run` → { meta: { changes } }, atomic `batch`).
 * Tests run the D1 adapter and the account code against it; the SQL engine is the same SQLite.
 */
export function fakeD1(db: DatabaseSync): D1Like {
  const statement = (sql: string, values: unknown[] = []): D1StatementLike & { exec(): { meta: { changes: number } } } => ({
    bind: (...v) => statement(sql, v),
    first: async <T>() => { const row = db.prepare(sql).get(...(values as SQLInputValue[])); return (row ? { ...row } : null) as T | null; },
    all: async <T>() => {
      const results = db.prepare(sql).all(...(values as SQLInputValue[])).map(r => ({ ...r })) as T[];
      // D1 reports changes on all() too, e.g. for UPDATE … RETURNING.
      return { results, meta: { changes: /^\s*select\b/i.test(sql) ? 0 : Number((db.prepare('SELECT changes() AS n').get() as { n: number }).n) } };
    },
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(values as SQLInputValue[])).changes) } }),
    exec: () => ({ meta: { changes: Number(db.prepare(sql).run(...(values as SQLInputValue[])).changes) } }),
  });
  return {
    prepare: sql => statement(sql),
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try { const out = statements.map(s => (s as ReturnType<typeof statement>).exec()); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}
