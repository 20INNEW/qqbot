/** #1356: detection and the once-per-window reload guard of ChunkErrorBoundary. */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const store = new Map<string, string>()
let broken = false
Object.defineProperty(globalThis, 'window', { configurable: true, value: { sessionStorage: {
  getItem: (k: string) => { if (broken) throw new Error('blocked'); return store.get(k) ?? null },
  setItem: (k: string, v: string) => { if (broken) throw new Error('blocked'); store.set(k, v) },
} } })
const { isChunkLoadError, claimAutoReload, RELOAD_WINDOW_MS } = await import('../src/chunk-error.ts')

test('chunk load failures are recognised across browsers and plain errors are not', () => {
  for (const message of ['Failed to fetch dynamically imported module: https://x/assets/a-1.js', 'error loading dynamically imported module', 'Importing a module script failed.', 'Unable to preload CSS for /assets/a.css'])
    assert.equal(isChunkLoadError(new TypeError(message)), true, message)
  assert.equal(isChunkLoadError(Object.assign(new Error('x'), { name: 'ChunkLoadError' })), true)
  for (const e of [new Error('Cannot read properties of undefined'), new TypeError('x is not a function'), null, undefined, 'Failed to fetch dynamically imported module'])
    assert.equal(isChunkLoadError(e), false, String(e))
})

test('auto reload is granted once per window, then again after it, and never when storage is blocked', () => {
  store.clear()
  assert.equal(claimAutoReload(1_000_000), true)
  assert.equal(claimAutoReload(1_000_000 + 1000), false, 'a second failure right after the reload does not loop')
  assert.equal(claimAutoReload(1_000_000 + RELOAD_WINDOW_MS + 1), true, 'a later deploy can reload again')
  broken = true
  assert.equal(claimAutoReload(9_000_000_000), false, 'unreadable storage cannot prove it is not a loop')
})
