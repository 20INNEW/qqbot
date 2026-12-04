import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MAX_MIGRATED_TABLES,
  migratedTables,
  registryProblems,
} from './d1-table-registry.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('migrated tables follow CREATE, CREATE VIRTUAL, IF NOT EXISTS and later DROP in file order', () => {
  const migrations = [
    { name: '0002_b.sql', sql: 'DROP TABLE IF EXISTS old;\nCREATE TABLE IF NOT EXISTS c (id TEXT);' },
    { name: '0001_a.sql', sql: '-- CREATE TABLE commented (x)\nCREATE TABLE old (id TEXT);\nCREATE VIRTUAL TABLE a_fts USING fts5(x);\nCREATE INDEX i ON old(id);' },
  ];
  assert.deepEqual([...migratedTables(migrations)].sort(), ['a_fts', 'c']);
});

test('a rebuilt table keeps the name it is renamed to', () => {
  const migrations = [
    { name: '0001.sql', sql: 'CREATE TABLE crawler_daily (id TEXT);' },
    { name: '0002.sql', sql: 'CREATE TABLE crawler_daily_new (id TEXT);\nINSERT INTO crawler_daily_new SELECT id FROM crawler_daily;\nDROP TABLE crawler_daily;\nALTER TABLE crawler_daily_new RENAME TO crawler_daily;' },
  ];
  assert.deepEqual([...migratedTables(migrations)].sort(), ['crawler_daily']);
});

test('table-count ratchet rejects migrated table counts above maxTables and allows at or below', () => {
  const migrations = [
    { name: '0001.sql', sql: 'CREATE TABLE a (x);\nCREATE TABLE b (x);\nCREATE TABLE c (x);' },
  ];
  assert.deepEqual(registryProblems({ migrations, maxTables: 3 }), []);
  assert.deepEqual(registryProblems({ migrations, maxTables: 4 }), []);

  const over = registryProblems({ migrations, maxTables: 2 });
  assert.equal(over.length, 1);
  assert.match(over[0], /D1 table count 3 exceeds MAX_MIGRATED_TABLES \(2\)/);
  assert.match(over[0], /consolidate/);
  assert.match(over[0], /maintainer approval/);

  // Dropping a table brings the count back under the ratchet.
  const afterDrop = [
    ...migrations,
    { name: '0002.sql', sql: 'DROP TABLE c;' },
  ];
  assert.deepEqual(registryProblems({ migrations: afterDrop, maxTables: 2 }), []);
});

test('real gateway/migrations stays within MAX_MIGRATED_TABLES', () => {
  const dir = path.join(root, 'gateway', 'migrations');
  const migrations = fs.readdirSync(dir)
    .filter(n => n.endsWith('.sql'))
    .sort()
    .map(name => ({ name, sql: fs.readFileSync(path.join(dir, name), 'utf8') }));
  assert.equal(MAX_MIGRATED_TABLES, 94);
  assert.ok(migratedTables(migrations).size <= MAX_MIGRATED_TABLES);
  assert.deepEqual(registryProblems({ migrations }), []);
});
