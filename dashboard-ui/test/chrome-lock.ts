import { closeSync, constants, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const LOCK = path.join(tmpdir(), 'qqbot-dashboard-chrome.lock')
const STALE_MS = 180_000

/** One headless Chrome at a time for this machine. The lock file stores the holder pid. */
export function chromeLockPath() {
  return LOCK
}

export type ChromeLockOptions = {
  /** Private path for tests. Omit it to use the machine-wide lock. */
  lockPath?: string
}

function holderPid(lockPath: string) {
  try {
    const text = readFileSync(lockPath, 'utf8').trim()
    if (!/^[1-9]\d*$/.test(text)) return undefined
    const pid = Number(text)
    return Number.isSafeInteger(pid) ? pid : undefined
  } catch {
    return undefined
  }
}

/** `true` alive, `false` gone, `undefined` when the signal could not be checked. */
function holderAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EPERM') return true
    if (code === 'ESRCH') return false
    return undefined
  }
}

/** A dead holder is removed at once. Anything else still waits out the age window, so a reused pid cannot keep the lock forever. */
function releaseStaleLock(lockPath: string) {
  let pid: number | undefined
  let age = 0
  try {
    pid = holderPid(lockPath)
    age = Date.now() - statSync(lockPath).mtimeMs
  } catch {
    return false
  }
  const dead = pid !== undefined && holderAlive(pid) === false
  if (!dead && age <= STALE_MS) return false
  try {
    unlinkSync(lockPath)
  } catch {
    return false
  }
  return true
}

export async function acquireChromeLock(options?: ChromeLockOptions) {
  const lockPath = options?.lockPath ?? LOCK
  let fd: number | undefined
  for (;;) {
    try {
      fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY)
      try {
        writeSync(fd, String(process.pid))
      } catch (error) {
        closeSync(fd)
        fd = undefined
        try { unlinkSync(lockPath) } catch { /* already gone */ }
        throw error
      }
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (!releaseStaleLock(lockPath)) await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (fd !== undefined) closeSync(fd)
    try { unlinkSync(lockPath) } catch { /* already removed */ }
  }
}
