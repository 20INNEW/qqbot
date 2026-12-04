// The self-hosted pnpm store must survive the job temp directory (#669).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'persistent-pnpm-store.sh');

function run(env) {
  return spawnSync('bash', [script], { encoding: 'utf8', env });
}

test('writes an absolute store dir outside the job temp directory', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'qqbot-pnpm-home-'));
  const envFile = path.join(home, 'github-env');
  const runnerTemp = path.join(home, 'actions-runner', '_work', '_temp');
  try {
    const result = run({
      HOME: home,
      RUNNER_TEMP: runnerTemp,
      GITHUB_ENV: envFile,
      PATH: process.env.PATH,
    });
    assert.equal(result.status, 0, result.stderr);
    const store = path.join(home, '.local', 'share', 'qqbot-pnpm-store');
    assert.equal(result.stdout, `pnpm store: ${store}\n`);
    assert.equal(
      readFileSync(envFile, 'utf8'),
      `npm_config_store_dir=${store}\npnpm_config_store_dir=${store}\n`,
    );
    assert.equal(statSync(store).isDirectory(), true);
    assert.equal(store.includes('_temp'), false);
    assert.equal(store.includes('setup-pnpm'), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('refuses an empty HOME and a store inside RUNNER_TEMP', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'qqbot-pnpm-temp-'));
  const envFile = path.join(home, 'github-env');
  try {
    const empty = run({ HOME: '', GITHUB_ENV: envFile, PATH: process.env.PATH });
    assert.notEqual(empty.status, 0);
    assert.match(empty.stderr, /HOME is empty/);
    assert.equal(empty.stdout, '');

    const inside = run({
      HOME: home,
      RUNNER_TEMP: home,
      GITHUB_ENV: envFile,
      PATH: process.env.PATH,
    });
    assert.notEqual(inside.status, 0);
    assert.match(inside.stderr, /inside RUNNER_TEMP/);
    assert.throws(() => readFileSync(envFile, 'utf8'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('rejects a home path that would break the GITHUB_ENV line', () => {
  const result = run({
    HOME: '/tmp/not a home',
    PATH: process.env.PATH,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unexpected characters/);
  assert.equal(result.stdout, '');
});

test('shellcheck is clean', (t) => {
  const which = spawnSync('shellcheck', ['-V'], { encoding: 'utf8' });
  if (which.error && which.error.code === 'ENOENT') {
    t.skip('shellcheck is not installed');
    return;
  }
  const result = spawnSync('shellcheck', ['-s', 'bash', script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
