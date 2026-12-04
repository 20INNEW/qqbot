/** #1356: a section chunk fails when the user opens it: the sidebar survives and the section shows the error. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { buildTo, entryChunk } from './bundle-graph.ts'
import { runEntry, sleep } from './bundle-dom.ts'

test('a failed section chunk keeps the admin shell, shows 加载失败 inline, and reloads once', { timeout: 120_000 }, async () => {
  const dir = buildTo()
  try {
    const section = fs.readdirSync(path.join(dir, 'assets')).find(f => /^SupportInbox-.*\.js$/.test(f))!
    fs.writeFileSync(path.join(dir, 'assets', section), 'throw new TypeError("Failed to fetch dynamically imported module: /assets/' + section + '")')
    const page = { items: [], total: 0, page: 1, pageSize: 20 }
    const { win, root, waitFor } = await runEntry(dir, entryChunk(dir), 'http://127.0.0.1/admin', p => p === '/api/me' ? { authed: true, via: 'password' } : page)
    // happy-dom does not load stylesheets, so vite's CSS preload would wait forever for their load event.
    new win.MutationObserver(() => { for (const l of win.document.querySelectorAll('link[rel=stylesheet]')) l.dispatchEvent(new win.Event('load')) }).observe(win.document.head, { childList: true })
    let reloads = 0
    Object.defineProperty(win.location, 'reload', { configurable: true, value: () => { reloads++ } })
    await waitFor(() => (root.textContent ?? '').includes('群聊讨论'))
    const nav = [...root.querySelectorAll('button')].find(b => (b.textContent ?? '').trim() === '问题反馈')
    assert.ok(nav, 'the admin sidebar rendered')
    ;(nav as HTMLButtonElement).click()
    await waitFor(() => (root.textContent ?? '').includes('加载失败，请刷新'))
    assert.match(root.textContent ?? '', /加载失败，请刷新/, 'the section shows the error')
    assert.ok([...root.querySelectorAll('button')].some(b => (b.textContent ?? '').trim() === '问题反馈'), 'the sidebar is still there, not a blank page')
    assert.equal(reloads, 1, 'one automatic reload')
    await sleep(300)
    assert.equal(reloads, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
