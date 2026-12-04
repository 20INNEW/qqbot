/** #1393: CopilotKit is a lazy chunk. The public first screen neither loads nor requests it, and no CopilotKit stylesheet is emitted. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { brotliSize, initialChunks, readonlyBuild } from './bundle-graph.ts'

// Measured at main 35c9da0 (before this change): brotli of all chunks the HTML loads up front, node:zlib defaults.
const BASELINE_INITIAL_BROTLI = 229_676
// The bridge shares a few helpers (tslib) with the shell, which makes the bundler extract them into their own chunk, and the transport switch lives in the shell: +1,964 B measured.
const ALLOWED_GROWTH = 2_000
const COPILOT_MARKERS = ['@copilotkit', 'CopilotKitCore', 'AbstractAgent', 'HttpAgent']

test('CopilotKit only loads through the lazy bridge chunk', { timeout: 120_000 }, () => {
  const dir = readonlyBuild()
  const assets = path.join(dir, 'assets')
  const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
  const initial = initialChunks(dir)
  const bridge = fs.readdirSync(assets).filter(f => /^CopilotBridge-.*\.js$/.test(f)).map(f => `assets/${f}`)
  assert.equal(bridge.length, 1, 'the bridge is its own chunk')
  assert.ok(!initial.includes(bridge[0]), 'the shell does not load the bridge up front')
  const entry = initial.find(f => /index-/.test(f))!
  assert.ok(read(entry).includes(path.basename(bridge[0])), 'the shell reaches the bridge through a dynamic import only')
  // Anything the bridge chunk owns outright must not appear in the first screen.
  const owned = COPILOT_MARKERS.filter(m => read(bridge[0]).includes(m) || fs.readdirSync(assets).some(f => f.endsWith('.js') && !initial.includes(`assets/${f}`) && read(`assets/${f}`).includes(m)))
  assert.ok(owned.length > 0, 'the markers are findable in the lazy chunks')
  for (const marker of owned) for (const file of initial) assert.ok(!read(file).includes(marker), `${marker} must not be in ${file}`)
  for (const file of fs.readdirSync(assets).filter(f => f.endsWith('.css'))) assert.ok(!/copilotkit/i.test(read(`assets/${file}`)), `${file} carries no CopilotKit styles`)
  const size = brotliSize(dir, initial)
  assert.ok(size <= BASELINE_INITIAL_BROTLI + ALLOWED_GROWTH, `first-screen scripts are ${size} brotli bytes, over ${BASELINE_INITIAL_BROTLI} + ${ALLOWED_GROWTH}`)
})
