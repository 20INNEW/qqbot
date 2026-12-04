// Temp directories for tests, removed when the test process exits (#1470).
// A bare mkdtempSync leaves its directory behind on every run; on a CI runner whose tmpdir nothing sweeps,
// that adds up to gigabytes. 'exit' also fires after process.exit() and an uncaught error, but not on SIGKILL.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dirs = new Set<string>();
let hooked = false;

export function removeTmpDirs(): void {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.clear();
}

export function mkTmp(prefix: string): string {
  if (!hooked) {
    hooked = true;
    process.on('exit', removeTmpDirs);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.add(dir);
  return dir;
}
