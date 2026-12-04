import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';

/**
 * Asynchronous SQL in the shape of Cloudflare D1 (#324). Code written against this interface runs
 * unchanged on `node:sqlite` (tests, and the origin until its data moves) and on D1 in the Worker.
 *
 * What D1 does not have is not offered here either: there is no exec and no interactive transaction.
 * `batch` is the only unit that applies several statements atomically, and it cannot branch on what
 * it reads. Invariants that need "read, decide, write" are expressed as conditional statements
 * (`UPDATE … WHERE used=0`, checking `changes`) or rely on unique indexes.
 */
export type SqlValue = string | number | null;
export interface SqlStatement {
  /** A new statement with these values; the original stays reusable. */
  bind(...values: SqlValue[]): SqlStatement;
  /** The first row, or null when there is none. */
  first<T = Record<string, SqlValue>>(): Promise<T | null>;
  all<T = Record<string, SqlValue>>(): Promise<T[]>;
  run(): Promise<{ changes: number }>;
}
export interface SqlDb {
  prepare(sql: string): SqlStatement;
  /** All statements or none. */
  batch(statements: SqlStatement[]): Promise<{ changes: number }[]>;
}

/** D1 accepts strings, finite numbers and null; anything else is a bug that would only surface on D1. */
export function checked(values: unknown[]): SqlValue[] {
  for (const v of values) {
    const ok = v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
    if (!ok) throw new TypeError(`sql bind: unsupported value of type ${v === undefined ? 'undefined' : typeof v}`);
  }
  return values as SqlValue[];
}

const STMT_CACHE_MAX = 512;
const stmtCaches = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

function prepareCached(db: DatabaseSync, sql: string): StatementSync {
  let cache = stmtCaches.get(db);
  if (!cache) {
    cache = new Map();
    stmtCaches.set(db, cache);
  }
  const hit = cache.get(sql);
  if (hit) {
    cache.delete(sql);
    cache.set(sql, hit);
    return hit;
  }
  const compiled = db.prepare(sql);
  if (cache.size >= STMT_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(sql, compiled);
  return compiled;
}

class NodeStatement implements SqlStatement {
  constructor(private readonly db: DatabaseSync, readonly sql: string, readonly values: SqlValue[] = []) {}
  bind(...values: SqlValue[]): SqlStatement { return new NodeStatement(this.db, this.sql, checked(values)); }
  private stmt() { return prepareCached(this.db, this.sql); }
  // node:sqlite rows have a null prototype; D1 rows are plain objects. Copy so both behave alike.
  async first<T>(): Promise<T | null> { const row = this.stmt().get(...(this.values as SQLInputValue[])); return row ? { ...row } as T : null; }
  async all<T>(): Promise<T[]> { return this.stmt().all(...(this.values as SQLInputValue[])).map(row => ({ ...row }) as T); }
  async run() { return this.runNow(); }
  /** Synchronous, for batch: nothing else can interleave. */
  runNow() { return { changes: Number(this.stmt().run(...(this.values as SQLInputValue[])).changes) }; }
}

/**
 * The part of Cloudflare's D1 binding used here. Declared locally: `src/` is built without the
 * Workers types, and the Worker passes its real `env.<binding>`.
 */
export interface D1Like {
  prepare(sql: string): D1StatementLike;
  batch(statements: D1StatementLike[]): Promise<{ meta: { changes: number } }[]>;
}
export interface D1StatementLike {
  bind(...values: unknown[]): D1StatementLike;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}

class D1Statement implements SqlStatement {
  constructor(private readonly db: D1Like, readonly sql: string, readonly values: SqlValue[] = []) {}
  bind(...values: SqlValue[]): SqlStatement { return new D1Statement(this.db, this.sql, checked(values)); }
  /** A fresh D1 statement per call, so this one stays reusable whatever D1 does with bound statements. */
  native(): D1StatementLike { const s = this.db.prepare(this.sql); return this.values.length ? s.bind(...this.values) : s; }
  async first<T>(): Promise<T | null> { return (await this.native().first<T>()) ?? null; }
  async all<T>(): Promise<T[]> { return (await this.native().all<T>()).results; }
  async run() { return { changes: (await this.native().run()).meta.changes }; }
}

/** D1 behind the same interface; `batch` is D1's own, which applies all statements or none. */
export function d1Sql(db: D1Like): SqlDb {
  return {
    prepare: sql => new D1Statement(db, sql),
    async batch(statements) {
      const own = statements.map(s => { if (!(s instanceof D1Statement)) throw new TypeError('sql batch: foreign statement'); return s.native(); });
      return (await db.batch(own)).map(r => ({ changes: r.meta.changes }));
    },
  };
}

/** `node:sqlite` behind the D1 shape. Calls run synchronously underneath, so a batch is one transaction. */
export function nodeSql(db: DatabaseSync): SqlDb {
  return {
    prepare: sql => new NodeStatement(db, sql),
    async batch(statements) {
      const own = statements.map(s => { if (!(s instanceof NodeStatement)) throw new TypeError('sql batch: foreign statement'); return s; });
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = own.map(s => s.runNow());
        db.exec('COMMIT');
        return out;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

class NodeD1Statement implements D1StatementLike {
  constructor(private readonly db: DatabaseSync, readonly sql: string, readonly values: SqlValue[] = []) {}
  bind(...values: unknown[]): D1StatementLike { return new NodeD1Statement(this.db, this.sql, checked(values)); }
  private stmt() { return prepareCached(this.db, this.sql); }
  async first<T>(): Promise<T | null> { const row = this.stmt().get(...(this.values as SQLInputValue[])); return row ? { ...row } as T : null; }
  async all<T>(): Promise<{ results: T[] }> { return { results: this.stmt().all(...(this.values as SQLInputValue[])).map(row => ({ ...row }) as T) }; }
  async run(): Promise<{ meta: { changes: number } }> { return this.runNow(); }
  runNow(): { meta: { changes: number } } { return { meta: { changes: Number(this.stmt().run(...(this.values as SQLInputValue[])).changes) } }; }
}

/** Exposes `node:sqlite` as a `D1Like` binding for direct D1 callers on Node 24 VPS deployments. */
export function nodeD1(db: DatabaseSync): D1Like {
  return {
    prepare: sql => new NodeD1Statement(db, sql),
    async batch(statements) {
      const own = statements.map(s => { if (!(s instanceof NodeD1Statement)) throw new TypeError('d1 batch: foreign statement'); return s; });
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = own.map(s => s.runNow());
        db.exec('COMMIT');
        return out;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}
