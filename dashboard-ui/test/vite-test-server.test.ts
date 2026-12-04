/** #650: Vite test servers must not take the shared HMR port. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createTestServer } from './vite-test-server.ts'

const skip = new Set(['vite-test-server.ts', 'vite-test-server.test.ts'])

test('dashboard-ui tests start Vite through createTestServer', () => {
  const dir = import.meta.dirname
  for (const name of readdirSync(dir)) {
    if (!/\.(?:ts|mjs)$/.test(name) || skip.has(name)) continue
    const source = readFileSync(path.join(dir, name), 'utf8')
    assert.equal(/import\s*\{[^}]*\bcreateServer\b[^}]*\}\s*from 'vite'/.test(source), false, name)
  }
})

test('two vite test servers leave the shared HMR port unused', async () => {
  const configFile = path.join(import.meta.dirname, '../vite.config.ts')
  const a = await createTestServer({
    configFile,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  })
  const b = await createTestServer({
    configFile,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  })
  try {
    assert.equal(a.config.server.hmr, false)
    assert.equal(b.config.server.hmr, false)
    assert.equal(a.config.server.ws, false)
    assert.equal(b.config.server.ws, false)
  } finally {
    await Promise.all([a.close(), b.close()])
  }
})
