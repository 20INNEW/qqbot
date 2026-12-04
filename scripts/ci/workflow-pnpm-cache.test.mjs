// Self-hosted runners must not upload the pnpm store (#573).
// The hygiene job runs this file without installing dependencies, so the parser stays local.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWorkflowYaml } from './workflow-yaml.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function expr(value) {
  return String(value ?? '').replace(/^\$\{\{\s*/, '').replace(/\s*\}\}$/, '').trim();
}

function hostedOnly(step) {
  const text = expr(step.if);
  if (!text || text.includes('||')) return false;
  return /runner\.environment\s*!=\s*['"]self-hosted['"]/.test(text);
}

function uses(step, action) {
  return typeof step.uses === 'string' && (step.uses === action || step.uses.startsWith(`${action}@`));
}

function isFalse(value) {
  return value === false || value === 'false';
}

function mentionsPnpm(value) {
  if (typeof value === 'string') return value.includes('pnpm');
  if (Array.isArray(value)) return value.some(mentionsPnpm);
  if (value && typeof value === 'object') return Object.values(value).some(mentionsPnpm);
  return false;
}

function jobRunsPnpm(job) {
  return (job.steps ?? []).some(step => typeof step.run === 'string' && /(^|\n)\s*pnpm(\s|$)/.test(step.run));
}

// A job whose runs-on is a fixed self-hosted label list never lands on GitHub-hosted ubuntu.
function fixedSelfHosted(job) {
  return Array.isArray(job?.['runs-on']) && job['runs-on'].includes('self-hosted');
}

function runText(step) {
  return typeof step?.run === 'string' ? step.run : '';
}

function isPnpmInstall(step) {
  return runText(step).split('\n').some(line => /^\s*pnpm\b/.test(line) && /\binstall\b/.test(line));
}

function isPersistentStore(step) {
  return runText(step).includes('scripts/ci/persistent-pnpm-store.sh');
}

// True only when the step cannot run on GitHub-hosted ubuntu.
function selfHostedOnly(step) {
  const text = expr(step.if);
  if (!text || text.includes('||')) return false;
  return /runner\.environment\s*==\s*['"]self-hosted['"]/.test(text);
}

// pnpm's default store follows PNPM_HOME. Self-hosted jobs set that to the job
// temp directory, which is deleted with the job (#669).
function persistentStoreProblems(steps, job, where) {
  const installAt = steps.findIndex(isPnpmInstall);
  const storeSteps = steps.map((step, index) => ({ step, index })).filter(item => isPersistentStore(item.step));
  if (installAt < 0) {
    if (storeSteps.length > 0) return [`${where}: persistent pnpm store is set but the job does not install`];
    return [];
  }
  if (storeSteps.length !== 1) return [`${where}: self-hosted pnpm install needs one persistent store step`];
  const store = storeSteps[0];
  if (store.index >= installAt) return [`${where}: persistent pnpm store must be set before pnpm install`];
  if (runText(store.step).includes('runner.temp') || runText(store.step).includes('_temp')) {
    return [`${where}: persistent pnpm store points at the job temp directory`];
  }
  if (fixedSelfHosted(job)) {
    if (hostedOnly(store.step)) return [`${where}: fixed self-hosted job skips the persistent pnpm store`];
    return [];
  }
  if (!selfHostedOnly(store.step)) return [`${where}: persistent pnpm store must run only on self-hosted runners`];
  return [];
}

function problemsFor(doc, file) {
  const problems = [];
  const jobs = doc?.jobs;
  if (!jobs || typeof jobs !== 'object') return [`${file}: no jobs map`];
  for (const [name, job] of Object.entries(jobs)) {
    const steps = job?.steps ?? [];
    const where = `${file}: ${name}`;
    if (!Array.isArray(steps)) {
      problems.push(`${where}: steps is not a list`);
      continue;
    }
    for (const step of steps) {
      if (!step || typeof step !== 'object') continue;
      if (uses(step, 'actions/setup-node') && !hostedOnly(step)) {
        if (step.with && Object.prototype.hasOwnProperty.call(step.with, 'cache')) {
          problems.push(`${where}: self-hosted setup-node sets cache (${step.with.cache})`);
        }
        if (!isFalse(step.with?.['package-manager-cache'])) {
          problems.push(`${where}: self-hosted setup-node must set package-manager-cache: false`);
        }
      }
      if (uses(step, 'pnpm/action-setup') && !hostedOnly(step) && step.with && !isFalse(step.with.cache) && step.with.cache != null) {
        problems.push(`${where}: self-hosted pnpm/action-setup sets cache (${step.with.cache})`);
      }
      if (uses(step, 'actions/cache') && !hostedOnly(step) && mentionsPnpm(step.with)) {
        problems.push(`${where}: self-hosted actions/cache mentions pnpm`);
      }
    }
    problems.push(...persistentStoreProblems(steps, job, where));
    if (fixedSelfHosted(job)) {
      if (jobRunsPnpm(job)) {
        const nodeSteps = steps.filter(step => uses(step, 'actions/setup-node'));
        if (nodeSteps.length !== 1 || nodeSteps.some(step => hostedOnly(step) || step.with?.cache != null || !isFalse(step.with?.['package-manager-cache']))) {
          problems.push(`${where}: fixed self-hosted job must not upload the pnpm store`);
        }
        const pnpmSteps = steps.filter(step => uses(step, 'pnpm/action-setup'));
        if (pnpmSteps.length !== 1 || pnpmSteps[0].with?.dest !== '${{ runner.temp }}/setup-pnpm') {
          problems.push(`${where}: fixed self-hosted job must give pnpm its own dest`);
        }
      }
      continue;
    }
    if (!jobRunsPnpm(job)) {
      for (const step of steps) {
        if (uses(step, 'actions/setup-node') && step.with?.cache === 'pnpm') {
          problems.push(`${where}: job does not run pnpm but setup-node caches it`);
        }
      }
      continue;
    }
    const hosted = steps.filter(step => uses(step, 'actions/setup-node') && hostedOnly(step));
    if (hosted.length !== 1 || hosted[0].with?.cache !== 'pnpm') {
      problems.push(`${where}: GitHub-hosted setup-node must keep cache: pnpm`);
    } else {
      const dependencyPath = hosted[0].with['cache-dependency-path'];
      const dashboard = steps.some(step => typeof step.run === 'string' && step.run.includes('dashboard-ui'));
      if (dashboard && dependencyPath !== 'dashboard-ui/pnpm-lock.yaml') {
        problems.push(`${where}: hosted cache must keep dashboard-ui/pnpm-lock.yaml`);
      }
      if (!dashboard && dependencyPath != null) {
        problems.push(`${where}: hosted cache must keep the default lockfile`);
      }
    }
  }
  return problems;
}

test('parser reads nested steps, flow sequences, and block scalars', () => {
  const doc = parseWorkflowYaml(`
on:
  pull_request:
  push:
    branches: [main]
jobs:
  example:
    steps:
      - uses: actions/setup-node@abc # v5
        if: runner.environment != 'self-hosted'
        with:
          node-version: '24'
          cache: pnpm
      - run: |
          echo "suite shards: $SHARDS"
          pnpm install
`);
  assert.deepEqual(Object.keys(doc.on), ['pull_request', 'push']);
  assert.equal(doc.on.pull_request, null);
  assert.deepEqual(doc.on.push.branches, ['main']);
  assert.equal(doc.jobs.example.steps[0].with.cache, 'pnpm');
  assert.equal(doc.jobs.example.steps[0].if, "runner.environment != 'self-hosted'");
  assert.match(doc.jobs.example.steps[1].run, /pnpm install/);
});

test('the checker flags a self-hosted pnpm store upload', () => {
  const cached = parseWorkflowYaml(`
jobs:
  typecheck:
    steps:
      - run: pnpm install
      - uses: actions/setup-node@abc
        if: runner.environment == 'self-hosted'
        with:
          cache: pnpm
          package-manager-cache: false
      - uses: actions/cache@abc
        with:
          path: ~/.local/share/pnpm/store
`);
  const implicit = parseWorkflowYaml(`
jobs:
  typecheck:
    steps:
      - run: pnpm install
      - uses: actions/setup-node@abc
        with:
          node-version: '24'
`);
  assert.ok(problemsFor(cached, 'fixture.yml').some(problem => problem.includes('sets cache')));
  assert.ok(problemsFor(cached, 'fixture.yml').some(problem => problem.includes('actions/cache')));
  assert.ok(problemsFor(implicit, 'fixture.yml').some(problem => problem.includes('package-manager-cache')));
});

test('a fixed self-hosted job may omit the GitHub-hosted pnpm cache', () => {
  const doc = parseWorkflowYaml(`
jobs:
  fixed-mac:
    runs-on: [self-hosted, qqbot-ci, macOS]
    steps:
      - uses: pnpm/action-setup@abc
        with:
          version: '10.34.5'
          dest: \${{ runner.temp }}/setup-pnpm
      - uses: actions/setup-node@abc
        with:
          node-version: '24'
          package-manager-cache: false
      - name: Persistent pnpm store
        run: bash scripts/ci/persistent-pnpm-store.sh
      - run: pnpm install
`);
  assert.deepEqual(problemsFor(doc, 'fixture.yml'), []);
  const cached = parseWorkflowYaml(`
jobs:
  fixed-mac:
    runs-on: [self-hosted, qqbot-ci, macOS]
    steps:
      - uses: pnpm/action-setup@abc
        with:
          dest: \${{ runner.temp }}/setup-pnpm
      - uses: actions/setup-node@abc
        with:
          cache: pnpm
          package-manager-cache: false
      - run: pnpm install
`);
  assert.ok(problemsFor(cached, 'fixture.yml').some(problem => problem.includes('must not upload')));
});

test('self-hosted workflow branches do not cache the pnpm store', () => {
  const files = ['.github/workflows/ci.yml', '.github/workflows/dashboard.yml'];
  const problems = [];
  const docs = [];
  for (const file of files) {
    const doc = parseWorkflowYaml(readFileSync(path.join(root, file), 'utf8'));
    docs.push(doc);
    problems.push(...problemsFor(doc, file));
  }
  assert.deepEqual(problems, []);

  const [ci, dashboard] = docs;
  assert.deepEqual(Object.keys(ci.jobs), ['changes', 'typecheck', 'suites', 'gateway']);
  assert.deepEqual(ci.jobs.changes.steps.map(step => step.uses ?? step.run ?? step.name), [
    'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09',
    'actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444',
    'node scripts/ci/changed-scope.mjs',
    'node scripts/ci/check-hygiene.mjs',
    'node --test scripts/ci/*.test.mjs',
  ]);
  assert.equal(ci.jobs.typecheck.steps.filter(step => uses(step, 'actions/setup-node')).length, 0);
  assert.equal(ci.jobs.suites.steps.filter(step => uses(step, 'actions/setup-node')).length, 2);
  assert.equal(Object.hasOwn(ci.jobs, 'macos-strict'), false);
  assert.equal(Object.hasOwn(ci.jobs, 'suite-shards'), false);
  assert.equal(ci.jobs.gateway.steps.filter(step => uses(step, 'actions/setup-node')).length, 1);
  assert.equal(ci.jobs.changes.steps.filter(step => uses(step, 'actions/setup-node')).length, 1);
  assert.equal(dashboard.jobs.build.steps.filter(step => uses(step, 'actions/setup-node')).length, 2);
  assert.equal(dashboard.jobs.build.steps.find(step => hostedOnly(step) && uses(step, 'actions/setup-node')).with['cache-dependency-path'], 'dashboard-ui/pnpm-lock.yaml');

  for (const [file, doc] of [['.github/workflows/ci.yml', ci], ['.github/workflows/dashboard.yml', dashboard]]) {
    for (const [name, job] of Object.entries(doc.jobs)) {
      const steps = job.steps ?? [];
      const installAt = steps.findIndex(isPnpmInstall);
      if (installAt < 0) continue;
      const storeAt = steps.findIndex(isPersistentStore);
      assert.ok(storeAt >= 0 && storeAt < installAt, `${file}: ${name} store step`);
      const store = steps[storeAt];
      assert.equal(store.run, 'bash scripts/ci/persistent-pnpm-store.sh');
      if (fixedSelfHosted(job)) assert.equal(store.if, undefined);
      else assert.equal(selfHostedOnly(store), true, `${file}: ${name}`);
    }
  }
});

test('a pnpm install without the persistent store is rejected', () => {
  const missing = parseWorkflowYaml(`
jobs:
  fixed-mac:
    runs-on: [self-hosted, qqbot-ci, macOS]
    steps:
      - uses: pnpm/action-setup@abc
        with:
          dest: \${{ runner.temp }}/setup-pnpm
      - uses: actions/setup-node@abc
        with:
          package-manager-cache: false
      - run: pnpm install
`);
  assert.ok(problemsFor(missing, 'fixture.yml').some(problem => problem.includes('one persistent store step')));

  const after = parseWorkflowYaml(`
jobs:
  fixed-mac:
    runs-on: [self-hosted, qqbot-ci, macOS]
    steps:
      - uses: actions/setup-node@abc
        with:
          package-manager-cache: false
      - run: pnpm install
      - run: bash scripts/ci/persistent-pnpm-store.sh
`);
  assert.ok(problemsFor(after, 'fixture.yml').some(problem => problem.includes('before pnpm install')));

  const onHosted = parseWorkflowYaml(`
jobs:
  typecheck:
    steps:
      - run: bash scripts/ci/persistent-pnpm-store.sh
      - run: pnpm install
      - uses: actions/setup-node@abc
        if: runner.environment != 'self-hosted'
        with:
          cache: pnpm
`);
  assert.ok(problemsFor(onHosted, 'fixture.yml').some(problem => problem.includes('only on self-hosted')));
});

const runsOn = "${{ fromJSON(vars.CI_RUNS_ON || '\"ubuntu-24.04\"') }}";

test('gateway skips on its own dependency paths (#675), and typecheck stays a required check name (#653)', () => {
  const ci = parseWorkflowYaml(readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'));
  const suites = ci.jobs.suites;
  const typecheck = ci.jobs.typecheck;
  const gateway = ci.jobs.gateway;
  const skip = "${{ !cancelled() && needs.changes.outputs.backend != 'false' }}";

  assert.equal(gateway.needs, suites.needs);
  assert.equal(gateway.needs, 'changes');
  assert.equal(gateway.if, "${{ !cancelled() && needs.changes.outputs.gateway != 'false' }}");
  assert.equal(suites.if, skip);
  assert.equal(typecheck.name, 'typecheck');
  assert.equal(typecheck.if, '${{ always() }}');
  assert.deepEqual(typecheck.needs, ['changes', 'suites']);
  assert.equal(jobRunsPnpm(typecheck), false);
  assert.equal(typecheck.steps.some(step => uses(step, 'pnpm/action-setup')), false);
  assert.equal(suites.outputs.typecheck, '${{ steps.typecheck.outputs.typecheck }}');
  assert.equal(suites.strategy, undefined);
  for (const [name, job] of Object.entries(ci.jobs)) {
    assert.equal(job['runs-on'], runsOn, name);
  }

  const installAt = suites.steps.findIndex(step => step.run === 'pnpm install --frozen-lockfile --ignore-scripts');
  const typecheckAt = suites.steps.findIndex(step => step.id === 'typecheck');
  const suitesAt = suites.steps.findIndex(step => typeof step.run === 'string' && step.run.includes('run-suites.mjs'));
  assert.ok(installAt >= 0 && typecheckAt > installAt && suitesAt > typecheckAt);
  assert.equal(suites.steps[typecheckAt].if, undefined);
  assert.match(suites.steps[typecheckAt].run, /pnpm typecheck/);
  assert.match(suites.steps[typecheckAt].run, /typecheck=success/);
  assert.match(suites.steps[typecheckAt].run, /typecheck=failure/);
  assert.doesNotMatch(suites.steps.filter(step => step.id !== 'typecheck').map(step => step.run ?? '').join('\n'), /^pnpm typecheck$/m);
});

test('the typecheck report passes only on success or a UI-only skip (#653)', () => {
  const ci = parseWorkflowYaml(readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'));
  const script = ci.jobs.typecheck.steps[0].run;
  const cases = [
    ['typecheck success passes even when offline suites failed', { TYPECHECK: 'success', SUITES: 'failure', BACKEND: 'true' }, 0],
    ['suites success with typecheck success passes', { TYPECHECK: 'success', SUITES: 'success', BACKEND: 'true' }, 0],
    ['typecheck success passes after a hygiene failure', { TYPECHECK: 'success', SUITES: 'success', BACKEND: '' }, 0],
    ['reported typecheck failure fails the check', { TYPECHECK: 'failure', SUITES: 'failure', BACKEND: 'true' }, 1],
    ['UI-only skip passes without a typecheck report', { TYPECHECK: '', SUITES: 'skipped', BACKEND: 'false' }, 0],
    ['green suites with no typecheck report fails closed', { TYPECHECK: '', SUITES: 'success', BACKEND: 'true' }, 1],
    ['failed suites with no typecheck report fails', { TYPECHECK: '', SUITES: 'failure', BACKEND: 'true' }, 1],
    ['skipped suites still needed by the classifier fail', { TYPECHECK: '', SUITES: 'skipped', BACKEND: 'true' }, 1],
    ['skipped suites with an unknown backend fail', { TYPECHECK: '', SUITES: 'skipped', BACKEND: '' }, 1],
    ['cancelled suites fail', { TYPECHECK: '', SUITES: 'cancelled', BACKEND: 'false' }, 1],
  ];
  for (const [name, env, status] of cases) {
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
    assert.equal(result.status, status, `${name}\n${result.stdout}${result.stderr}`);
  }
});

function needsOf(job) {
  if (job?.needs == null || job.needs === '') return [];
  return Array.isArray(job.needs) ? job.needs : [job.needs];
}

test('hygiene is the changes job name and still a required check (#674)', () => {
  const ci = parseWorkflowYaml(readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'));
  assert.equal(ci.jobs.hygiene, undefined);
  assert.equal(ci.jobs.changes.name, 'hygiene');
  assert.equal(ci.jobs.changes.if, undefined);
  assert.deepEqual(needsOf(ci.jobs.changes), []);
  const names = Object.values(ci.jobs).map(job => job.name);
  for (const required of ['typecheck', 'suites', 'gateway', 'hygiene']) {
    assert.equal(names.filter(name => name === required).length, 1, required);
  }
  const steps = ci.jobs.changes.steps;
  const scopeAt = steps.findIndex(step => step.id === 'scope');
  const hygieneAt = steps.findIndex(step => step.run === 'node scripts/ci/check-hygiene.mjs');
  const testsAt = steps.findIndex(step => step.run === 'node --test scripts/ci/*.test.mjs');
  assert.ok(scopeAt > 0 && hygieneAt > scopeAt && testsAt > hygieneAt);
  assert.equal(steps[scopeAt]['continue-on-error'], undefined);
  assert.equal(steps[hygieneAt]['continue-on-error'], undefined);
  assert.equal(steps[testsAt]['continue-on-error'], undefined);
  assert.equal(steps[0].with['fetch-depth'], '2');
  assert.equal(ci.jobs.changes.outputs.backend, '${{ steps.scope.outputs.backend }}');
});

test('a failed changes job still runs every downstream job (#674)', () => {
  const ci = parseWorkflowYaml(readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'));
  const dependents = Object.entries(ci.jobs).filter(([, job]) => needsOf(job).includes('changes'));
  assert.deepEqual(dependents.map(([id]) => id), ['typecheck', 'suites', 'gateway']);
  for (const [id, job] of dependents) {
    const condition = String(job.if ?? '');
    assert.match(condition, /!cancelled\s*\(|\balways\s*\(|\bfailure\s*\(/, id);
    assert.doesNotMatch(condition, /\bsuccess\s*\(/, id);
    assert.doesNotMatch(condition, /needs\.changes\.result/, id);
    if (condition.includes('backend')) {
      assert.match(condition, /needs\.changes\.outputs\.backend\s*!=\s*'false'/, id);
      assert.doesNotMatch(condition, /backend\s*==\s*'true'/, id);
    }
  }
});

test('suites records typecheck success and failure for the typecheck job (#653)', () => {
  const ci = parseWorkflowYaml(readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'));
  const script = ci.jobs.suites.steps.find(step => step.id === 'typecheck').run;
  for (const [code, expected] of [[0, 'success'], [3, 'failure']]) {
    const dir = mkdtempSync(path.join(tmpdir(), 'qqbot-typecheck-'));
    try {
      const bin = path.join(dir, 'bin');
      mkdirSync(bin);
      writeFileSync(path.join(bin, 'pnpm'), `#!/bin/sh\nexit ${code}\n`);
      chmodSync(path.join(bin, 'pnpm'), 0o755);
      const output = path.join(dir, 'github-output');
      const result = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: { PATH: `${bin}:${process.env.PATH ?? ''}`, GITHUB_OUTPUT: output },
      });
      assert.equal(readFileSync(output, 'utf8').trim(), `typecheck=${expected}`);
      assert.equal(result.status, code);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
