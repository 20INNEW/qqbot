// #670: strict tests run when /private/tmp is a real directory, and say why they skip or fail otherwise.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { privateTmpStatus } from '../../native-strict/private-tmp.mjs';

const root = path.resolve(import.meta.dirname, '../..');

function pyGate(target) {
  const script = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location('reader_tests', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
try:
    mod.private_tmp_gate(sys.argv[2])
    print('RUN')
except Exception as error:
    print(type(error).__name__)
    print(str(error))
`;
  const result = spawnSync('python3', ['-c', script, path.join(root, 'native-strict/test_reader.py'), target], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const [kind, ...rest] = result.stdout.trim().split('\n');
  return { kind, message: rest.join('\n') };
}

test('a missing directory skips in node and python with the same reason', () => {
  const missing = path.join(mkdtempSync(path.join(tmpdir(), 'qqbot-private-tmp-')), 'absent');
  const js = privateTmpStatus(missing);
  const py = pyGate(missing);
  assert.equal(js.action, 'skip');
  assert.equal(py.kind, 'SkipTest');
  assert.equal(py.message, js.reason);
  assert.match(js.reason, /not a directory/);
  assert.match(js.reason, /does not create it/);
  assert.match(js.reason, /not a symlink/);
});

test('a real directory runs in node and python', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qqbot-private-tmp-'));
  assert.equal(lstatSync(dir).isSymbolicLink(), false);
  assert.equal(privateTmpStatus(dir).action, 'run');
  assert.equal(pyGate(dir).kind, 'RUN');
  rmSync(dir, { recursive: true, force: true });
});

test('a symlink fails in node and python and does not count as a directory', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qqbot-private-tmp-'));
  const target = path.join(dir, 'real');
  const link = path.join(dir, 'link');
  mkdirSync(target);
  symlinkSync(target, link);
  const js = privateTmpStatus(link);
  const py = pyGate(link);
  assert.equal(js.action, 'fail');
  assert.equal(py.kind, 'AssertionError');
  assert.equal(py.message, js.reason);
  assert.match(js.reason, /symlink/);
  assert.match(js.reason, /does not create it/);
  rmSync(dir, { recursive: true, force: true });
});

test('a regular file fails in node and python', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qqbot-private-tmp-'));
  const file = path.join(dir, 'file');
  writeFileSync(file, 'x');
  const js = privateTmpStatus(file);
  const py = pyGate(file);
  assert.equal(js.action, 'fail');
  assert.equal(py.kind, 'AssertionError');
  assert.equal(py.message, js.reason);
  assert.match(js.reason, /not a directory/);
  assert.doesNotMatch(js.reason, /strict tests skip/);
  rmSync(dir, { recursive: true, force: true });
});

test('an unreadable path fails instead of skipping', () => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) return;
  const dir = mkdtempSync(path.join(tmpdir(), 'qqbot-private-tmp-'));
  const hidden = path.join(dir, 'hidden');
  mkdirSync(hidden);
  const blocked = path.join(hidden, 'blocked');
  writeFileSync(blocked, 'x');
  chmodSync(hidden, 0);
  try {
    const js = privateTmpStatus(blocked);
    const py = pyGate(blocked);
    assert.equal(js.action, 'fail');
    assert.equal(py.kind, 'AssertionError');
    assert.equal(py.message, js.reason);
    assert.match(js.reason, /not usable/);
    assert.doesNotMatch(js.reason, /strict tests skip/);
  } finally {
    chmodSync(hidden, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});
