/** Offline tests for the site shell: in-app navigation, the public response cache, the date range
 * picker and search suggestions. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { internalPath } from '../src/public/router.ts'
import { cachedView, keptView, rememberPublic, forgetPublic } from '../src/resource-state.ts'
import { dayOf, dateOf, rangeLabel } from '../src/public/date-range.ts'
import { pushRecent, suggestionsFor } from '../src/public/search-hints.ts'

const link = (href: string, over: Partial<Parameters<typeof internalPath>[0]> = {}) => ({ href, target: '', download: false, button: 0, modified: false, ...over })
const ORIGIN = 'https://site.example'

test('router: plain clicks on public pages stay in the app', () => {
  assert.equal(internalPath(link(`${ORIGIN}/picks`), ORIGIN), '/picks')
  assert.equal(internalPath(link(`${ORIGIN}/entries?id=e1`), ORIGIN), '/entries?id=e1')
  assert.equal(internalPath(link(`${ORIGIN}/?view=qa&id=c1`), ORIGIN), '/?view=qa&id=c1')
  assert.equal(internalPath(link(`${ORIGIN}/qa/01234567-%E9%97%AE`), ORIGIN), '/qa/01234567-%E9%97%AE')
  assert.equal(internalPath(link(`${ORIGIN}/qa/0123456789abcdef01234567-%E9%97%AE`), ORIGIN), null, 'old 24-hex links leave the app so the server can 301')
  assert.equal(internalPath(link(`${ORIGIN}/about#privacy`), ORIGIN), '/about#privacy')
})

test('router: everything else is a normal navigation', () => {
  assert.equal(internalPath(link(`${ORIGIN}/admin`), ORIGIN), null, 'admin has its own shell')
  assert.equal(internalPath(link('https://other.example/picks'), ORIGIN), null)
  assert.equal(internalPath(link(`${ORIGIN}/picks`, { target: '_blank' }), ORIGIN), null)
  assert.equal(internalPath(link(`${ORIGIN}/picks`, { modified: true }), ORIGIN), null)
  assert.equal(internalPath(link(`${ORIGIN}/picks`, { button: 1 }), ORIGIN), null)
  assert.equal(internalPath(link(`${ORIGIN}/picks`, { download: true }), ORIGIN), null)
  assert.equal(internalPath(link(`${ORIGIN}/assets/app-abcdef12.js`), ORIGIN), null)
  assert.equal(internalPath(link(`${ORIGIN}/api/public/meta`), ORIGIN), null)
})

test('cache: a public response is shown at once while it is fetched again', () => {
  forgetPublic()
  const url = '/api/public/topics'
  assert.deepEqual(cachedView({ data: undefined, error: undefined, refreshError: undefined, loading: true }, url), { data: undefined, error: undefined, refreshError: undefined, loading: true })
  rememberPublic(url, { items: [1] })
  assert.deepEqual(cachedView({ data: undefined, error: undefined, refreshError: undefined, loading: true }, url).data, { items: [1] })
  assert.equal(cachedView({ data: undefined, error: undefined, refreshError: undefined, loading: true }, url).loading, false)
  // A settled answer always wins over the cache.
  assert.deepEqual(cachedView({ data: { items: [2] }, error: undefined, refreshError: undefined, loading: false }, url).data, { items: [2] })
  for (let i = 0; i < 300; i++) rememberPublic(`/api/public/x${i}`, i)
  assert.equal(cachedView({ data: undefined, error: undefined, refreshError: undefined, loading: true }, url).loading, true, 'old entries are evicted')
})

test('kept view: a new filter keeps showing the last results until its own answer arrives', () => {
  const loading = { data: undefined, error: undefined, refreshError: undefined, loading: true }
  assert.deepEqual(keptView(loading, undefined), { ...loading, pending: false }, 'nothing to keep on first load')
  assert.deepEqual(keptView(loading, { key: '/a?page=1', data: [1] }), { ...loading, data: [1], loading: false, pending: true })
  assert.deepEqual(keptView(loading, { key: '/a?page=1', error: { kind: 'http', status: 500 } as never }), { ...loading, pending: false }, 'an error is not kept')
  const done = { data: [2], error: undefined, refreshError: undefined, loading: false }
  assert.deepEqual(keptView(done, { key: '/a?page=2', data: [2] }), { ...done, pending: false })
})

test('date range: picker days map to API days and read naturally', () => {
  assert.equal(dayOf(new Date(2026, 8, 5)), '2026-09-05')
  assert.equal(dayOf(dateOf('2026-09-05')!), '2026-09-05')
  assert.equal(dateOf(''), undefined)
  assert.equal(rangeLabel('', ''), '全部日期')
  assert.equal(rangeLabel('2026-09-01', '2026-09-30'), '09-01 – 09-30')
  assert.equal(rangeLabel('2026-09-01', '2026-09-01'), '09-01')
  assert.equal(rangeLabel('2026-09-01', ''), '09-01 以后')
  assert.equal(rangeLabel('', '2026-09-30'), '09-30 以前')
})

test('search hints: recent searches stay short and unique, suggestions match the draft', () => {
  assert.deepEqual(pushRecent(['RAG', 'MCP'], ' mcp '), ['mcp', 'RAG'])
  assert.deepEqual(pushRecent(['a', 'b', 'c', 'd', 'e', 'f'], 'g'), ['g', 'a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(pushRecent(['a'], '   '), ['a'])
  const pool = { recent: ['上下文工程', 'RAG'], topics: ['Agent 工程', '求职与学习'] }
  assert.deepEqual(suggestionsFor('', pool).map(s => s.kind + ':' + s.text), ['recent:上下文工程', 'recent:RAG', 'topic:Agent 工程', 'topic:求职与学习'])
  assert.deepEqual(suggestionsFor('ag', pool).map(s => s.text), ['RAG', 'Agent 工程'], 'case-insensitive, recent first')
  assert.deepEqual(suggestionsFor('上下', pool).map(s => s.text), ['上下文工程'])
})
