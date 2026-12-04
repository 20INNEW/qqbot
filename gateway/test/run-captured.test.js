// Regression for #1526: check-d1-migrations hit `spawnSync npx ENOBUFS` once wrangler's output
// outgrew Node's default 1MB maxBuffer. runCaptured must survive far larger output.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runCaptured } from '../scripts/run-captured.mjs';

const big = (n, stream) => ['-e', `process.${stream}.write('x'.repeat(${n}))`];

test('runCaptured survives 20MB of stdout and stderr', () => {
  assert.equal(runCaptured(process.execPath, big(20 * 1024 * 1024, 'stdout')), '');
  assert.equal(runCaptured(process.execPath, big(20 * 1024 * 1024, 'stderr')), '');
});

test('runCaptured returns stdout when asked, even if large', () => {
  const out = runCaptured(process.execPath, big(5 * 1024 * 1024, 'stdout'), { readStdout: true });
  assert.equal(out.length, 5 * 1024 * 1024);
});

test('runCaptured throws with the output tail on non-zero exit', () => {
  assert.throws(
    () => runCaptured(process.execPath, ['-e', "console.error('boom-tail'); process.exit(3)"]),
    /exited 3[\s\S]*boom-tail/,
  );
});
