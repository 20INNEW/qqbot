/** #1522: a public page chunk fails to load: the server-rendered body stays, with a retry entry, instead of a blank page. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { buildTo, entryChunk } from './bundle-graph.ts'
import { runEntry } from './bundle-dom.ts'

const SSR = '<article id="entry-ssr"><h1>合成标题</h1><p>服务器渲染的正文：合成内容</p></article>'

test('a failed public page chunk keeps the server-rendered body and shows a refresh entry', { timeout: 120_000 }, async () => {
  const dir = buildTo()
  try {
    const chunk = fs.readdirSync(path.join(dir, 'assets')).find(f => /^EntryPage-.*\.js$/.test(f))!
    fs.writeFileSync(path.join(dir, 'assets', chunk), `throw new TypeError("Failed to fetch dynamically imported module: /assets/${chunk}")`)
    const { win, root, waitFor } = await runEntry(dir, entryChunk(dir), 'http://127.0.0.1/a/12-demo', p => p === '/api/public/meta' ? { enabled: true } : {}, SSR)
    new win.MutationObserver(() => { for (const l of win.document.querySelectorAll('link[rel=stylesheet]')) l.dispatchEvent(new win.Event('load')) }).observe(win.document.head, { childList: true })
    Object.defineProperty(win.location, 'reload', { configurable: true, value: () => {} })
    await waitFor(() => (root.textContent ?? '').includes('加载失败'))
    const text = root.textContent ?? ''
    assert.ok(text.length > 0, 'the page is not blank')
    assert.match(text, /服务器渲染的正文：合成内容/, 'the server-rendered body is still there')
    assert.match(text, /加载失败，请刷新/, 'the failure is explained')
    assert.ok([...root.querySelectorAll('button')].some(b => (b.textContent ?? '').trim() === '刷新页面'), 'a retry entry is offered')
    assert.ok(root.querySelector('header, nav'), 'the site shell survives')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
