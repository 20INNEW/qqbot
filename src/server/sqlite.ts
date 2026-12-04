import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Opens a local SQLite database configured for Node 24 VPS production use:
 * WAL mode, 5s busy timeout, strict foreign keys, and memory temp store.
 */
export function openNodeSqlite(filePath: string): DatabaseSync {
  const dir = path.dirname(filePath);
  if (filePath !== ':memory:' && !filePath.startsWith('file:')) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(filePath, { timeout: 5000 });
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA cache_size=-64000; PRAGMA temp_store=MEMORY;');
  return db;
}

/**
 * Applies pending `*.sql` migrations from `migrationsDir` in filename order and records
 * them in `d1_migrations` so existing migration checks stay compatible.
 */
export function applyMigrations(db: DatabaseSync, migrationsDir: string): { applied: string[]; total: number } {
  db.exec('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);');
  const existingRows = db.prepare('SELECT name FROM d1_migrations').all() as { name: string }[];
  const done = new Set(existingRows.map(row => row.name));
  const files = fs.readdirSync(migrationsDir).filter(name => name.endsWith('.sql')).sort();
  const insert = db.prepare('INSERT INTO d1_migrations (name) VALUES (?)');
  const applied: string[] = [];
  for (const name of files) {
    if (done.has(name)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, name), 'utf8');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      insert.run(name);
      db.exec('COMMIT');
      applied.push(name);
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw new Error(`migration ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { applied, total: files.length };
}
