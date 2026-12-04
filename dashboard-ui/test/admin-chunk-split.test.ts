/** #1341: the admin workspace is a separate chunk; visitors on public routes never load or request it. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { brotliSize, entryChunk, initialChunks, readonlyBuild } from './bundle-graph.ts'
import { runEntry, sleep } from './bundle-dom.ts'

// Measured at ca0d5da (one 1,154,592-byte entry): brotli quality 11, node:zlib defaults.
const BASELINE_ENTRY_BROTLI = 274_142
const ADMIN_MARKERS = ['模型设置', '话题管理', '/api/admin']

test('the public shell loads no admin code, and the admin chunk is fetched on demand', { timeout: 120_000 }, async () => {
  const dir = readonlyBuild()
  const initial = initialChunks(dir)
    const entry = entryChunk(dir)
    const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')

    const deferred = fs.readdirSync(path.join(dir, 'assets')).filter(f => f.endsWith('.js')).map(f => `assets/${f}`).filter(f => !initial.includes(f))
    const admin = fs.readdirSync(path.join(dir, 'assets')).filter(f => /^AdminApp-.*\.js$/.test(f)).map(f => `assets/${f}`)
    assert.equal(admin.length, 1, 'AdminApp is its own chunk')
    assert.ok(!initial.includes(admin[0]), 'the shell does not load the admin chunk up front')
    assert.ok(read(entry).includes(path.basename(admin[0])), 'the entry reaches the admin chunk through a dynamic import')
    for (const marker of ADMIN_MARKERS) {
      assert.ok(deferred.some(file => read(file).includes(marker)), `${marker} lives in a chunk that loads on demand`)
      for (const file of initial) assert.ok(!read(file).includes(marker), `${marker} must not be in ${file}`)
    }
    for (const page of ['EntryReview', 'TopicManage', 'SupportInbox', 'AnalyticsSnapshot', 'UsageCards', 'ModelSettings', 'DataPage']) {
      assert.ok(!initial.some(file => path.basename(file).startsWith(`${page}-`)), `${page} is not loaded up front`)
    }

    // The issue's gate is on the entry chunk. The shared chunks next to it are reported in the PR, not gated.
    const entrySize = brotliSize(dir, [entry])
    assert.ok(entrySize <= BASELINE_ENTRY_BROTLI * 0.7, `entry chunk is ${entrySize} brotli bytes, over 70% of ${BASELINE_ENTRY_BROTLI}`)

    // Runtime: a visitor on a public route triggers no admin request and loads no admin chunk.
    const page = { items: [], total: 0, page: 1, pageSize: 20 }
    const { win, requested, waitFor } = await runEntry(dir, entry, 'http://127.0.0.1/entries', () => page)
    await waitFor(() => requested.some(p => p.startsWith('/api/public/')))
    await sleep(300)
    assert.ok(requested.some(p => p.startsWith('/api/public/')), 'the public page rendered and fetched its data')
    assert.deepEqual(requested.filter(p => p === '/api/me' || p.startsWith('/api/admin')), [], 'no admin request from a public route')
    const loaded = [...win.document.querySelectorAll('script[src], link[href]')].map(el => el.getAttribute('src') ?? el.getAttribute('href') ?? '')
    assert.ok(!loaded.some(u => /AdminApp-/.test(u)), 'the admin chunk is not requested from a public route')
})
