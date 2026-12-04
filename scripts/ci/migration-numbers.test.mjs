// gateway/migrations 编号唯一性（#1516）。hygiene 的 `node --test scripts/ci/*.test.mjs` 会跑这个文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HISTORICAL_DUPLICATES, migrationNumberProblems } from './migration-numbers.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function withDir(names, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrations-'));
  try {
    for (const n of names) fs.writeFileSync(path.join(dir, n), '-- test\n');
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('同号的两个新文件报错并列出文件名', () => {
  const problems = withDir(['0001_a.sql', '0002_first.sql', '0002_second.sql'], migrationNumberProblems);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /0002/);
  assert.match(problems[0], /0002_first\.sql/);
  assert.match(problems[0], /0002_second\.sql/);
});

test('不同编号、允许空号都通过', () => {
  assert.deepEqual(withDir(['0001_a.sql', '0004_b.sql'], migrationNumberProblems), []);
});

test('白名单只放行 0014 的两个已部署文件', () => {
  assert.deepEqual(Object.keys(HISTORICAL_DUPLICATES), ['0014']);
  const ok = withDir(['0014_dashboard_store.sql', '0014_projection_revision.sql'], migrationNumberProblems);
  assert.deepEqual(ok, []);
  const third = withDir(
    ['0014_dashboard_store.sql', '0014_projection_revision.sql', '0014_extra.sql'],
    migrationNumberProblems,
  );
  assert.equal(third.length, 1);
  assert.match(third[0], /0014_extra\.sql/);
  const other = withDir(['0014_dashboard_store.sql', '0014_other.sql'], migrationNumberProblems);
  assert.equal(other.length, 1);
  assert.match(other[0], /0014_other\.sql/);
});

test('文件名不合规报错', () => {
  for (const bad of ['001_short.sql', '0003_Upper.sql', '0003-dash.sql', 'abcd_x.sql', '0003_x.SQL', '0003_.sql']) {
    const problems = withDir([bad], migrationNumberProblems);
    assert.equal(problems.length, 1, bad);
    assert.ok(problems[0].includes(bad), bad);
  }
});

test('真实 gateway/migrations 目录通过', () => {
  assert.deepEqual(migrationNumberProblems(path.join(root, 'gateway', 'migrations')), []);
});
