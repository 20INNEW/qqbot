// Offline tests for the auto-discovering CI suite runner (#1470, #1721). Runs in the hygiene job.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { discoverSuitePlan, filterPlan, scratchBase, createScratch } from './run-suites.mjs';

test('discoverSuitePlan partitions offline Node, preload, Python, knownFailing, and excluded files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-discover-'));
  try {
    for (const dir of [
      'test/helpers',
      'test/fixtures',
      'connector/host/test',
      'native-strict',
    ]) fs.mkdirSync(path.join(root, dir), { recursive: true });

    fs.writeFileSync(path.join(root, 'test/alpha.ts'), "import test from 'node:test';\ntest('a', () => {});\n");
    fs.writeFileSync(path.join(root, 'test/helper-only.ts'), 'export const x = 1;\n');
    fs.writeFileSync(path.join(root, 'test/helpers/h.ts'), "test('ignored', () => {});\n");
    fs.writeFileSync(path.join(root, 'test/fixtures/f.ts'), "test('ignored', () => {});\n");
    fs.writeFileSync(path.join(root, 'test/edge-routes-bench.ts'), 'export {};\n');
    fs.writeFileSync(path.join(root, 'test/one.py'), 'print(1)\n');
    fs.writeFileSync(path.join(root, 'connector/host/test/policy.test.js'), "test('p', () => {});\n");
    fs.writeFileSync(path.join(root, 'native-strict/test.mjs'), "test('ns', () => {});\n");
    fs.writeFileSync(path.join(root, 'native-strict/test_reader.py'), 'print(3)\n');

    const plan = discoverSuitePlan(root);
    assert.deepEqual(plan.nodePool, [
      'connector/host/test/policy.test.js',
      'native-strict/test.mjs',
      'test/alpha.ts',
    ]);
    assert.deepEqual(plan.documentPreload, []);
    assert.deepEqual(plan.brainPreload, []);
    assert.deepEqual(plan.python, ['native-strict/test_reader.py', 'test/one.py']);
    assert.deepEqual(plan.knownFailing, []);
    assert.deepEqual(plan.excluded, ['test/edge-routes-bench.ts']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('filterPlan narrows each suite bucket by exact path or substring', () => {
  const sample = {
    nodePool: ['test/guard.ts', 'test/cloud-review.ts', 'connector/host/test/relay.test.js'],
    documentPreload: [],
    brainPreload: [],
    python: ['native-strict/test_reader.py'],
    knownFailing: [],
    excluded: ['test/edge-routes-bench.ts'],
  };

  const single = filterPlan(sample, ['./test/guard.ts']);
  assert.deepEqual(single.nodePool, ['test/guard.ts']);
  assert.deepEqual(single.documentPreload, []);
  assert.deepEqual(single.brainPreload, []);
  assert.deepEqual(single.python, []);
  assert.deepEqual(single.knownFailing, []);

  const multi = filterPlan(sample, ['cloud', 'test_reader']);
  assert.deepEqual(multi.nodePool, ['test/cloud-review.ts']);
  assert.deepEqual(multi.python, ['native-strict/test_reader.py']);
});

test('scratchBase prefers an existing RUNNER_TEMP and falls back to tmpdir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-scratch-base-'));
  try {
    assert.equal(scratchBase({ RUNNER_TEMP: dir }), dir);
    assert.equal(scratchBase({ RUNNER_TEMP: path.join(dir, 'missing') }), os.tmpdir());
    assert.equal(scratchBase({}), os.tmpdir());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('createScratch makes ci-home-/ci-stats-/ci-model- under base and cleanup removes them twice-safely (#1470)', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-scratch-'));
  try {
    const s = createScratch(base);
    fs.writeFileSync(path.join(s.home, 'cache'), 'x');
    fs.writeFileSync(path.join(s.modelDir, 'model'), 'y');
    assert.match(path.basename(s.home), /^ci-home-/);
    assert.match(path.basename(s.statsDir), /^ci-stats-/);
    assert.match(path.basename(s.modelDir), /^ci-model-/);
    assert.equal(path.dirname(s.home), base);
    s.cleanup();
    s.cleanup();
    assert.deepEqual(fs.readdirSync(base), []);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

// Run the real script against a fixture repo with one zero-dep Node test + one Python script.
function fixtureRepo(runnerTemp, pyScript) {
  const root = fs.mkdtempSync(path.join(runnerTemp, 'repo-'));
  fs.mkdirSync(path.join(root, 'scripts/ci'), { recursive: true });
  fs.mkdirSync(path.join(root, 'test'));
  fs.mkdirSync(path.join(root, 'native-strict'));
  fs.copyFileSync(path.join(import.meta.dirname, 'run-suites.mjs'), path.join(root, 'scripts/ci/run-suites.mjs'));
  fs.copyFileSync(path.join(import.meta.dirname, '../ts-loader.mjs'), path.join(root, 'scripts/ts-loader.mjs'));
  fs.writeFileSync(path.join(root, 'test/one.test.mjs'), "import test from 'node:test';\ntest('ok', () => {});\n");
  fs.writeFileSync(path.join(root, 'test/p.py'), pyScript);
  return root;
}
const leftovers = dir => fs.readdirSync(dir).filter(f => /^ci-(home|stats|model)-/.test(f));

test('run-suites exits 2 when a filter matches no suite and leaves no scratch dirs', async () => {
  const rt = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-rt-'));
  try {
    const root = fixtureRepo(rt, 'pass\n');
    const child = spawn(process.execPath, [path.join(root, 'scripts/ci/run-suites.mjs'), 'nonexistent-filter-xyz'], { env: { ...process.env, RUNNER_TEMP: rt }, stdio: 'ignore' });
    const [status] = await once(child, 'close');
    assert.equal(status, 2);
    assert.deepEqual(leftovers(rt), []);
  } finally { fs.rmSync(rt, { recursive: true, force: true }); }
});

test('run-suites leaves no ci-home-/ci-stats-/ci-model- behind after a normal run and a failing run (#1470)', async () => {
  for (const code of ['pass', 'raise SystemExit(1)']) {
    const rt = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-rt-'));
    try {
      const root = fixtureRepo(rt, `import os\nopen(os.path.join(os.environ['HOME'], 'junk'), 'w').write('x')\n${code}\n`);
      const child = spawn(process.execPath, [path.join(root, 'scripts/ci/run-suites.mjs')], { env: { ...process.env, RUNNER_TEMP: rt }, stdio: 'ignore' });
      const [status] = await once(child, 'close');
      assert.equal(status, code === 'pass' ? 0 : 1);
      assert.deepEqual(leftovers(rt), []);
    } finally { fs.rmSync(rt, { recursive: true, force: true }); }
  }
});

test('run-suites removes its scratch dirs when it receives SIGTERM mid-suite (#1470)', async () => {
  const rt = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-rt-'));
  try {
    const root = fixtureRepo(rt, `import os, time\nopen(os.path.join(os.environ['HOME'], 'junk'), 'w').write('x')\nopen(os.path.join(os.environ['HOME'], 'ready'), 'w').write('x')\ntime.sleep(30)\n`);
    const child = spawn(process.execPath, [path.join(root, 'scripts/ci/run-suites.mjs'), 'test/p.py'], { env: { ...process.env, RUNNER_TEMP: rt }, stdio: 'ignore' });
    const deadline = Date.now() + 15000;
    const ready = () => leftovers(rt).some(d => fs.existsSync(path.join(rt, d, 'ready')));
    while (!ready() && Date.now() < deadline) await new Promise(r => setTimeout(r, 100));
    assert.ok(ready(), 'suite never started');
    child.kill('SIGTERM');
    const [status] = await once(child, 'close');
    assert.equal(status, 143);
    assert.deepEqual(leftovers(rt), []);
  } finally { fs.rmSync(rt, { recursive: true, force: true }); }
});

test('run-suites still runs when started through a symlinked path, as macOS tmpdir is (#1470)', async () => {
  const rt = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-rt-'));
  try {
    const root = fixtureRepo(rt, 'raise SystemExit(1)\n');
    const link = path.join(rt, 'link');
    fs.symlinkSync(root, link);
    const child = spawn(process.execPath, [path.join(link, 'scripts/ci/run-suites.mjs')], { env: { ...process.env, RUNNER_TEMP: rt }, stdio: 'ignore' });
    const [status] = await once(child, 'close');
    assert.equal(status, 1);
    assert.deepEqual(leftovers(rt), []);
  } finally { fs.rmSync(rt, { recursive: true, force: true }); }
});
