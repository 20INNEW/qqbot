/** #1356: the admin entry chunk fails to load (stale tab after a deploy): no blank page, one automatic reload. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { buildTo, entryChunk } from './bundle-graph.ts'
import { runEntry, sleep } from './bundle-dom.ts'

test('a failed AdminApp chunk shows 加载失败 with a refresh button and reloads once, not in a loop', { timeout: 120_000 }, async () => {
  const dir = buildTo()
  try {
    const admin = fs.readdirSync(path.join(dir, 'assets')).find(f => /^AdminApp-.*\.js$/.test(f))!
    fs.writeFileSync(path.join(dir, 'assets', admin), 'throw new TypeError("Failed to fetch dynamically imported module: /assets/' + admin + '")')
    let reloads = 0
    const { win, root, waitFor } = await runEntry(dir, entryChunk(dir), 'http://127.0.0.1/admin', () => ({ authed: false }))
    Object.defineProperty(win.location, 'reload', { configurable: true, value: () => { reloads++ } })
    await waitFor(() => (root.textContent ?? '').includes('加载失败，请刷新') || reloads > 0)
    // First failure: the page is replaced by an automatic reload (stubbed here), and the attempt is recorded.
    assert.equal(reloads, 1, 'a chunk error reloads once')
    assert.ok(win.sessionStorage.getItem('qqbot:chunk-reload-at'), 'the attempt is marked in sessionStorage')
    await waitFor(() => (root.textContent ?? '').includes('加载失败，请刷新'))
    assert.match(root.textContent ?? '', /加载失败，请刷新/, 'the page is not blank while the reload happens')
    assert.ok(root.querySelector('[role="alert"] button'), 'there is a refresh button')
    await sleep(300)
    assert.equal(reloads, 1, 'no further automatic reload')
    // Second tab load in the same session: the marker blocks the loop, the message stays for a manual refresh.
    ;(root.querySelector('[role="alert"] button') as HTMLButtonElement).click()
    assert.equal(reloads, 2, 'the button reloads on demand')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
