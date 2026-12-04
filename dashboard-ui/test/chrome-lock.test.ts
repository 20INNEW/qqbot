import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { acquireChromeLock, chromeLockPath } from './chrome-lock.ts'
import { chromeLockedTest } from './chrome-locked-test.ts'

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function spawnHolder(lockPath: string, holdMs = 0) {
  const holder = fileURLToPath(new URL('./chrome-lock-holder.ts', import.meta.url))
  const child = spawn(process.execPath, [holder, lockPath, String(holdMs)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  const collect = (chunk: Buffer) => { output += chunk.toString() }
  child.stdout?.on('data', collect)
  child.stderr?.on('data', collect)
  return { child, output: () => output }
}

async function waitForHolder(lockPath: string, pid: number, child: ChildProcess, output: () => string) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`holder exited before locking: ${output()}`)
    }
    try {
      if (readFileSync(lockPath, 'utf8').trim() === String(pid)) return
    } catch { /* not created yet */ }
    await delay(20)
  }
  throw new Error(`holder did not take the lock: ${output()}`)
}

test('Chrome 锁仍是全机共用的同一个文件', () => {
  assert.equal(chromeLockPath(), path.join(tmpdir(), 'qqbot-dashboard-chrome.lock'))
})

test('超过年龄窗口的锁仍会回收', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'chrome-lock-aged-'))
  const lockPath = path.join(dir, 'lock')
  writeFileSync(lockPath, String(process.pid))
  const old = new Date(Date.now() - 10 * 60_000)
  utimesSync(lockPath, old, old)
  const started = Date.now()
  const release = await acquireChromeLock({ lockPath })
  const waited = Date.now() - started
  try {
    assert.ok(waited < 1_000, `aged lock was not reclaimed (${waited}ms)`)
    assert.equal(readFileSync(lockPath, 'utf8').trim(), String(process.pid))
  } finally {
    release()
    rmSync(dir, { recursive: true, force: true })
  }
})

// The holder test and the timed test stay in this order. Default concurrency is 1,
// so the holder is still alive when the next test starts waiting.
const budgetDir = mkdtempSync(path.join(tmpdir(), 'chrome-lock-budget-'))
const budgetLock = path.join(budgetDir, 'lock')
let budgetChild: ChildProcess | undefined
let heldAt = 0

test('下一条计时前，持锁进程还占着锁', async () => {
  const spawned = spawnHolder(budgetLock, 3_000)
  budgetChild = spawned.child
  const pid = budgetChild.pid
  assert.ok(pid)
  try {
    await waitForHolder(budgetLock, pid, budgetChild, spawned.output)
  } catch (error) {
    budgetChild.kill('SIGKILL')
    throw error
  }
  heldAt = Date.now()
})

chromeLockedTest('等锁不计入这条测试的超时', 800, async () => {
  const waited = Date.now() - heldAt
  assert.ok(waited >= 1_500, `计时开始前只等了 ${waited}ms，没有等到持锁进程放开`)
}, { lockPath: budgetLock })

test('持锁进程被 SIGKILL 后，下一次马上拿到锁', { timeout: 20_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'chrome-lock-stale-'))
  const lockPath = path.join(dir, 'lock')
  const spawned = spawnHolder(lockPath)
  const { child } = spawned
  let release: (() => void) | undefined
  let pending: Promise<void> | undefined
  try {
    const pid = child.pid
    assert.ok(pid)
    await waitForHolder(lockPath, pid, child, spawned.output)
    let settled = false
    pending = acquireChromeLock({ lockPath }).then(fn => {
      settled = true
      release = fn
    })
    await delay(400)
    assert.equal(settled, false, 'took the lock while the holder was still alive')
    const exited = once(child, 'exit')
    child.kill('SIGKILL')
    const [, signal] = await exited
    assert.equal(signal, 'SIGKILL')
    assert.equal(existsSync(lockPath), true, 'killed holder removed the lock file')
    assert.equal(readFileSync(lockPath, 'utf8').trim(), String(pid))
    const started = Date.now()
    await pending
    const waited = Date.now() - started
    t.diagnostic(`reclaimed in ${waited}ms`)
    assert.ok(waited < 1_000, `dead holder was not cleared immediately (${waited}ms)`)
    assert.equal(readFileSync(lockPath, 'utf8').trim(), String(process.pid))
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    try { await pending } catch { /* acquire never started */ }
    release?.()
    rmSync(dir, { recursive: true, force: true })
  }
})

after(() => {
  if (budgetChild && budgetChild.exitCode === null && budgetChild.signalCode === null) budgetChild.kill('SIGKILL')
  rmSync(budgetDir, { recursive: true, force: true })
})
