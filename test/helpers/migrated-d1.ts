import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { accountDb, type AccountDb } from '../../src/accounts/account-db.js';
import { d1Sql, type D1Like, type SqlDb } from '../../src/db/sql.js';
import { fakeD1 } from '../fake-d1.js';

const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../gateway/migrations',
);

export function openMigratedDb(opts: { foreignKeys?: boolean; upto?: string } = {}): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  if (opts.foreignKeys !== false) db.exec('PRAGMA foreign_keys = ON');
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter(f => /^\d{4}_[a-z0-9_]+\.sql$/.test(f) && (!opts.upto || f <= opts.upto))
    .sort();
  for (const f of files) {
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
  return db;
}

export function openMigratedD1(opts?: { foreignKeys?: boolean; upto?: string }): {
  db: DatabaseSync;
  d1: D1Like;
  sql: SqlDb;
  accounts: AccountDb;
  close(): void;
} {
  const db = openMigratedDb(opts);
  const d1 = fakeD1(db);
  const sql = d1Sql(d1);
  const accounts = accountDb(sql);
  return {
    db,
    d1,
    sql,
    accounts,
    close() {
      db.close();
    },
  };
}
