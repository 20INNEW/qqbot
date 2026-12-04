/** Offline unit test for visible-tab refresh (moved from the root dashboard review suite, #200). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { visibleRefresh } from '../src/visible-refresh.ts'

test('visible UI refresh abort/cleanup/no overlap and retained callback state', async () => {
  const listeners = new Set<() => void>(); let visibility = 'visible'; let calls = 0; const signals: AbortSignal[] = []
  ;(globalThis as any).document = { get visibilityState() { return visibility }, addEventListener: (_: string, fn: () => void) => listeners.add(fn), removeEventListener: (_: string, fn: () => void) => listeners.delete(fn) }
  const stop = visibleRefresh(async signal => { calls++; signals.push(signal); await new Promise<void>(r => { signal.addEventListener('abort', () => r(), { once: true }) }) }, 5)
  assert.equal(calls, 1); await new Promise(r => setTimeout(r, 15)); assert.equal(calls, 1)
  visibility = 'hidden'; for (const fn of listeners) fn(); assert.equal(signals[0].aborted, true)
  await new Promise(r => setTimeout(r, 10)); assert.equal(calls, 1)
  visibility = 'visible'; for (const fn of listeners) fn(); assert.equal(calls, 2)
  stop(); assert.equal(signals[1].aborted, true); assert.equal(listeners.size, 0)
  await new Promise(r => setTimeout(r, 15)); assert.equal(calls, 2); delete (globalThis as any).document
})
