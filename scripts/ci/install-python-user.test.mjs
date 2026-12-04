// Offline checks for scripts/ci/install-python-user.sh.
// The real download is not part of CI: suite shards run the script themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'install-python-user.sh');

function source(fn, args = []) {
  return spawnSync('bash', ['-c', 'source "$1"; shift; "$@"', 'bash', script, fn, ...args], {
    encoding: 'utf8',
  });
}

test('uv asset map covers the Mac mini and Ubuntu hosts', () => {
  const arm = source('uv_asset', ['Darwin', 'arm64']);
  assert.equal(arm.status, 0, arm.stderr);
  assert.match(arm.stdout, /^uv-aarch64-apple-darwin\.tar\.gz [0-9a-f]{64}\n$/);
  const linux = source('uv_asset', ['Linux', 'x86_64']);
  assert.equal(linux.status, 0, linux.stderr);
  assert.match(linux.stdout, /^uv-x86_64-unknown-linux-gnu\.tar\.gz [0-9a-f]{64}\n$/);
  const missing = source('uv_asset', ['Windows', 'x86_64']);
  assert.notEqual(missing.status, 0);
  assert.equal(missing.stdout, '');
});

test('verify_sha256 accepts the digest of abc and rejects a mismatch', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qqbot-uv-sha-'));
  const file = path.join(dir, 'abc');
  try {
    writeFileSync(file, 'abc');
    const ok = source('verify_sha256', [file, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad']);
    assert.equal(ok.status, 0, ok.stderr);
    const bad = source('verify_sha256', [file, 'a'.repeat(64)]);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /checksum mismatch/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an unknown platform stops before any download', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qqbot-uv-fake-'));
  const bin = path.join(dir, 'bin');
  spawnSync('mkdir', ['-p', bin]);
  const curl = path.join(bin, 'curl');
  writeFileSync(curl, '#!/bin/sh\necho curl-was-called >&2\nexit 9\n');
  chmodSync(curl, 0o755);
  try {
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:/usr/bin:/bin`,
        QQBOT_CI_RUNNER_UNAME: 'Windows',
        QQBOT_CI_RUNNER_UNAME_M: 'x86_64',
        QQBOT_PYTHON_PREFIX: dir,
      },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /no uv build for Windows x86_64/);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /curl-was-called/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing prefix stops before any download', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qqbot-uv-path-'));
  const bin = path.join(dir, 'bin');
  spawnSync('mkdir', ['-p', bin]);
  const curl = path.join(bin, 'curl');
  writeFileSync(curl, '#!/bin/sh\necho curl-was-called >&2\nexit 9\n');
  chmodSync(curl, 0o755);
  try {
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:/usr/bin:/bin`,
        QQBOT_PYTHON_PREFIX: '',
        RUNNER_TEMP: '',
      },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /QQBOT_PYTHON_PREFIX or RUNNER_TEMP/);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /curl-was-called/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the installer does not invoke privilege escalation', () => {
  const text = spawnSync('cat', [script], { encoding: 'utf8' }).stdout;
  const executable = text.split('\n').filter(line => !line.trim().startsWith('#')).join('\n');
  assert.doesNotMatch(executable, /\bsudo\b/);
  assert.match(text, /--no-bin/);
  assert.match(text, /--managed-python/);
  assert.match(text, /version_info\[:2\] == \(3, 12\)/);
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
