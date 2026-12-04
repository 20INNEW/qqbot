import test from 'node:test'
import { acquireChromeLock, type ChromeLockOptions } from './chrome-lock.ts'

/** `timeout` starts after the lock is held, so waiting for another Chrome does not spend it. */
export function chromeLockedTest(name: string, timeout: number, fn: () => Promise<void>, options?: ChromeLockOptions) {
  if (process.env.QQBOT_SKIP_LAYOUT === '1' && !options?.lockPath) {
    return test(name, { skip: 'layout test (run pnpm --dir dashboard-ui test:layout)' }, () => {})
  }
  return test(name, async (t) => {
    const release = await acquireChromeLock(options)
    let started = false
    try {
      await t.test(name, { timeout }, async () => {
        started = true
        try {
          await fn()
        } finally {
          release()
        }
      })
    } finally {
      if (!started) release()
    }
  })
}
