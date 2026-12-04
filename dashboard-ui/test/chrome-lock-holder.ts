import { acquireChromeLock } from './chrome-lock.ts'

const lockPath = process.argv[2]
const holdMs = Number(process.argv[3] ?? '0')
if (!lockPath) throw new Error('lock path required')
const release = await acquireChromeLock({ lockPath })
if (!(holdMs > 0)) {
  // A bare pending promise does not keep the process alive, so the killed holder
  // would exit before the parent could signal it. The interval is cleared by SIGKILL.
  setInterval(() => {}, 60_000)
  await new Promise(() => {})
}
await new Promise(resolve => setTimeout(resolve, holdMs))
release()
