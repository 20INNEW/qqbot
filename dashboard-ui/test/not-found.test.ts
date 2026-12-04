// #1361: the one 404 page. Rules in src/public/not-found.ts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { NOT_FOUND_NOTE, NOT_FOUND_TITLE, WITHDRAWN_NOTE, WITHDRAWN_TITLE, notFoundEvent, pathKeywords, popularLinks, referrerPath } from '../src/public/not-found.ts'
import { parseRoute, documentTitle } from '../src/public/route.ts'

test('the copy is the agreed one, and a withdrawn item is told apart from one that never existed', () => {
  assert.equal(NOT_FOUND_TITLE, '这里什么都没夹到')
  assert.equal(NOT_FOUND_NOTE, '这个链接可能已经失效，或者里面的内容已经撤回。')
  assert.equal(WITHDRAWN_TITLE, '这条内容已被撤回')
  assert.equal(WITHDRAWN_NOTE, '提问人或管理员撤回了它，引用它的内容也一起下线了。')
})

test('keywords from a path: words kept, ids, numbers and page kinds dropped', () => {
  assert.equal(pathKeywords('/qa/0a1b2c3d4e-multi-agent-memory'), 'multi agent memory')
  assert.equal(pathKeywords('/topics/agent-engineering/memory'), 'agent engineering memory')
  assert.equal(pathKeywords('/a/0a1b2c3d-0000-4000-8000-000000000000-context-window'), 'context window')
  assert.equal(pathKeywords('/%E9%9A%8F%E4%BE%BF%E4%BB%80%E4%B9%88'), '随便什么')
  assert.equal(pathKeywords('/qa/doesnotexist'), 'doesnotexist')
  assert.equal(pathKeywords('/'), '')
  assert.equal(pathKeywords('/qa/12345'), '')
  assert.equal(pathKeywords('/%E0%A4%A'), '%E0%A4%A', 'a broken escape is kept as text, not thrown')
})

test('keywords are redacted and bounded', () => {
  assert.doesNotMatch(pathKeywords('/someone@example.com'), /@/)
  assert.doesNotMatch(pathKeywords('/q-1234567-x'), /\d{5}/)
  assert.ok([...pathKeywords('/' + 'a-'.repeat(100))].length <= 60)
  assert.ok(pathKeywords('/' + 'word-'.repeat(50)).split(' ').length <= 6)
})

test('referrer is origin and path only', () => {
  assert.equal(referrerPath('https://example.org/post/1?token=abc#frag'), 'https://example.org/post/1')
  assert.equal(referrerPath(''), '')
  assert.equal(referrerPath('android-app://com.x'), '')
  assert.equal(referrerPath('not a url'), '')
})

test('the 404 event carries path and referrer without query, and nothing from /admin', () => {
  assert.deepEqual(notFoundEvent('/qa/nope', 'https://example.org/x?y=1', false), { name: '页面找不到', data: { path: '/qa/nope', referrer: 'https://example.org/x', is_admin: false } })
  assert.equal(notFoundEvent('/x', '', true)?.data.is_admin, true)
  assert.equal(notFoundEvent('/x', '', 'yes')?.data.is_admin, false)
  assert.equal(notFoundEvent('/x', '')?.data.referrer, '')
  assert.equal(notFoundEvent('/admin/oops', ''), null)
  assert.doesNotMatch(String(notFoundEvent('/u@example.com', '')?.data.path), /@/)
})

test('popular links: at most four, none when there is no data', () => {
  const items = Array.from({ length: 9 }, (_, i) => ({ id: `e${i}`, title: `T${i}` }))
  assert.equal(popularLinks(items).length, 4)
  assert.deepEqual(popularLinks(undefined), [])
  assert.deepEqual(popularLinks([]), [])
  assert.deepEqual(popularLinks([{ id: 'a', title: '  ' }, { id: 'b', title: 'ok' }]).map(i => i.id), ['b'])
})

test('an address the site does not know is the notfound page, with its own tab title', () => {
  for (const path of ['/whatever', '/qa/doesnotexist', '/%E9%9A%8F%E4%BE%BF', '/topics/UPPER']) assert.equal(parseRoute(path, '').page, 'notfound', path)
  assert.equal(documentTitle('notfound'), '找不到页面 · 夹夹')
})
