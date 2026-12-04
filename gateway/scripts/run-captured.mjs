// Runs a command with stdout/stderr redirected to temp files instead of in-memory pipes, so huge
// output (wrangler's per-migration logs, #1526) can never hit Node's maxBuffer / ENOBUFS.
// Returns the stdout text; on failure throws with only the tail of the captured output.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TAIL_BYTES = 8192;

// Reads the last `max` bytes (all of it when max is omitted) of a file.
function readTail(file, max = Infinity) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  try {
    const len = Math.min(size, max);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}
const tail = file => readTail(file, TAIL_BYTES);

export function runCaptured(cmd, args, { readStdout = false, ...options } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-captured-'));
  const outFile = path.join(dir, 'stdout');
  const errFile = path.join(dir, 'stderr');
  const out = fs.openSync(outFile, 'w');
  const err = fs.openSync(errFile, 'w');
  try {
    const res = spawnSync(cmd, args, { ...options, stdio: ['ignore', out, err] });
    if (res.error) throw res.error;
    if (res.status !== 0) {
      throw new Error(`${cmd} ${args.join(' ')} exited ${res.status ?? res.signal}\n${tail(errFile)}\n${tail(outFile)}`);
    }
    return readStdout ? readTail(outFile) : '';
  } finally {
    fs.closeSync(out); fs.closeSync(err);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
