import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Crash-safe replacement of a small state file (#94, shared with #93): write a temporary file in the
 * same directory, fsync it, rename it over the target and fsync the directory. A crash or a full disk
 * leaves either the old or the new content, never a truncated file.
 */
/** `beforeRename` runs after the new content is durable and may throw to abandon the replacement. */
export function writeFileAtomic(file: string, data: string | Buffer, mode = 0o600, beforeRename?: () => void): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    const fd = fs.openSync(temp, 'wx', mode);
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    beforeRename?.();
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
  // Makes the rename itself durable. Windows cannot open a directory for fsync (unsupported, #66).
  if (process.platform !== 'win32') { const d = fs.openSync(dir, 'r'); try { fs.fsyncSync(d); } finally { fs.closeSync(d); } }
}

/** The repository's single atomic-replace implementation (#93); state files are almost always JSON. */
export function writeJsonAtomic(file: string, value: unknown, mode = 0o600): void {
  writeFileAtomic(file, JSON.stringify(value), mode);
}

/** Same steps as writeFileAtomic without blocking the event loop, for large archives. */
export async function writeFileAtomicAsync(file: string, data: string | Buffer, mode = 0o600): Promise<void> {
  const dir = path.dirname(file);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    const out = await fsp.open(temp, 'wx', mode);
    try { await out.writeFile(data); await out.sync(); } finally { await out.close(); }
    await fsp.rename(temp, file);
  } finally { await fsp.rm(temp, { force: true }); }
  if (process.platform !== 'win32') { const d = await fsp.open(dir, 'r'); try { await d.sync(); } finally { await d.close(); } }
}

/** A state file that exists but cannot be understood. Callers must not treat it as empty. */
export class CorruptStateError extends Error {
  constructor(readonly file: string) { super(`corrupt state file: ${path.basename(file)}`); this.name = 'CorruptStateError'; }
}

/** Parse a JSON state file: missing → undefined; present but unreadable or invalid → CorruptStateError. */
export function readJsonState<T>(file: string, valid: (value: unknown) => value is T): T | undefined {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e: any) { if (e?.code === 'ENOENT') return undefined; throw new CorruptStateError(file); }
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new CorruptStateError(file); }
  if (!valid(value)) throw new CorruptStateError(file);
  return value;
}
