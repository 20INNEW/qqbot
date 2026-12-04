/** #1341: /admin shows a loading state while the admin chunk loads, then the login form (no blank page). #1357: that state is clearly visible. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildTo, entryChunk } from './bundle-graph.ts'
import { runEntry, sleep } from './bundle-dom.ts'

test('/admin renders a loading state first, then loads the admin chunk and asks for login', { timeout: 120_000 }, async () => {
  const dir = buildTo()
  try {
    const { root, requested, waitFor, everRendered } = await runEntry(dir, entryChunk(dir), 'http://127.0.0.1/admin', path => path === '/api/me' ? { authed: false } : { items: [], total: 0, page: 1, pageSize: 20 })
    await waitFor(() => (root.textContent ?? '').includes('管理员登录'))
    assert.match(root.textContent ?? '', /管理员登录/, 'the admin chunk loaded and rendered the login form')
    const first = everRendered.find(html => html !== '')
    assert.ok(first && /aria-label="加载中"/.test(first) && !/管理员登录/.test(first), 'the first paint is a loading state, not a blank page or the form')
    // #1357: the loading state must be visibly a loading state, not one thin bar the colour of the page background.
    assert.match(first, /正在加载管理后台/, 'a text label says what is happening')
    assert.match(first, /animate-spin/, 'a spinner shows activity')
    assert.match(first, /motion-reduce:animate-none/, 'the spinner stops for reduced motion (#1437)')
    const blocks = first.match(/<div[^>]*data-slot="skeleton"[^>]*>/g) ?? []
    assert.ok(blocks.length >= 4, `several placeholder blocks, not one bar (got ${blocks.length})`)
    assert.ok(blocks.every(b => /\bborder-border\b/.test(b) && /bg-muted-foreground\/20/.test(b)), 'each block has an outline and a contrasting fill')
    assert.ok(requested.includes('/api/me'), 'the admin chunk checks the session')
    assert.equal(root.querySelector('[aria-label="加载中"]'), null, 'the loading state is gone once the chunk renders')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// #1358: the route test runs against the real bundle, not only the helper.
test('/administrator stays on the public site and never requests the admin chunk', { timeout: 120_000 }, async () => {
  const dir = buildTo()
  try {
    const answer = (path: string) => path === '/api/me' ? { authed: false } : { items: [], total: 0, page: 1, pageSize: 20 }
    const look = await runEntry(dir, entryChunk(dir), 'http://127.0.0.1/administrator', answer)
    await sleep(500)
    assert.doesNotMatch(look.root.textContent ?? '', /管理员登录/, '/administrator shows no admin login')
    assert.deepEqual(look.requested.filter(p => p === '/api/me' || p.startsWith('/api/admin')), [], 'no admin request from /administrator')
    const loaded = [...look.win.document.querySelectorAll('script[src], link[href]')].map(el => el.getAttribute('src') ?? el.getAttribute('href') ?? '')
    assert.ok(!loaded.some(u => /AdminApp-/.test(u)), 'the admin chunk is not requested from /administrator')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('/admin/ (trailing slash) still loads the admin app', { timeout: 120_000 }, async () => {
  const dir = buildTo()
  try {
    const { root, waitFor } = await runEntry(dir, entryChunk(dir), 'http://127.0.0.1/admin/', path => path === '/api/me' ? { authed: false } : { items: [], total: 0, page: 1, pageSize: 20 })
    await waitFor(() => (root.textContent ?? '').includes('管理员登录'))
    assert.match(root.textContent ?? '', /管理员登录/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// #1437: a deep link shows the same skeleton while the chunk loads, not a blank page and not the public site.
test('/admin/data (deep link) shows the same loading skeleton as /admin', { timeout: 120_000 }, async () => {
  const dir = buildTo()
  try {
    const answer = (path: string) => path === '/api/me' ? { authed: false } : { items: [], total: 0, page: 1, pageSize: 20 }
    const deep = await runEntry(dir, entryChunk(dir), 'http://127.0.0.1/admin/data', answer)
    await deep.waitFor(() => (deep.root.textContent ?? '').includes('管理员登录'))
    const first = deep.everRendered.find(html => html !== '')
    assert.ok(first && /data-slot="admin-loading"/.test(first) && /正在加载管理后台/.test(first), 'deep link first paint is the admin loading state')
    assert.match(first, /data-slot="admin-loading-sidebar"/)
    assert.match(first, /motion-reduce:animate-none/)
    assert.doesNotMatch(first, /管理员登录/)
    assert.match(deep.root.textContent ?? '', /管理员登录/, 'and the admin app takes over')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
