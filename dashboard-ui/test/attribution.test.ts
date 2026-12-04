import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contributorHref, documentTitle, parseRoute } from '../src/public/route.ts'
import { linkLabel } from '../src/public/present.ts'

test('#734: /u/<name> opens a contributor page; the name round-trips through the address', () => {
  for (const name of ['张三', 'Alice Wang', 'li.si-2024', 'agent_工程师']) {
    const href = contributorHref(name)
    assert.match(href, /^\/u\/(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+$/, 'same shape as gateway/lib/spa-routes.js')
    assert.deepEqual(parseRoute(href, ''), { page: 'contributor', id: name })
  }
  assert.equal(parseRoute('/u/', '').page, 'notfound')
  assert.equal(parseRoute('/u/a/b', '').page, 'notfound')
  assert.equal(parseRoute('/u/%E0%A4%A', '').page, 'notfound', 'a broken escape is not a page')
  assert.equal(documentTitle('contributor'), '贡献者 · 夹夹')
})

test('#734: a contributor link shows the profile or the host, never the full URL', () => {
  assert.equal(linkLabel('https://github.com/alice-example/repo?x=1'), 'github.com/alice-example')
  assert.equal(linkLabel('https://www.blog.example.org/2026/10/post'), 'blog.example.org')
  assert.equal(linkLabel('not a url'), '个人链接')
})
