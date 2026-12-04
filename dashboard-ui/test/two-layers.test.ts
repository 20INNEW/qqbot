/** #905: the visitor site has two layers, answers and raw discussion. 精华 is gone from folders, search and
 * the 推荐 list; the `discussion` type reads 观点对比 while its event value stays 群友讨论. #906: `/k/<id>` and
 * `/knowledge` are Worker 301s, not pages (gateway/test/legacy-knowledge.test.js). */
import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { ENTRY_TYPE_LABEL, typeLabel } from '../src/site-presets.ts'
import { eventTypeLabel, sourceCategory } from '../src/public/analytics.ts'
import { TOPIC_ITEM_KINDS, rememberTopicCatalog, resetTopicAllowlist, topicItemOpenEvent } from '../src/public/topic-analytics.ts'
import { parseRoute, picksHref } from '../src/public/route.ts'

test('the discussion type reads 观点对比; its event value is still 群友讨论', () => {
  assert.equal(ENTRY_TYPE_LABEL.discussion, '观点对比')
  assert.equal(typeLabel('discussion'), '观点对比')
  assert.equal(eventTypeLabel('discussion'), '群友讨论')
  assert.equal(eventTypeLabel('method'), '方法')
  assert.equal(eventTypeLabel('nope'), '条目')
  assert.equal(sourceCategory('条目', '?type=discussion'), '群友讨论')
  assert.equal(sourceCategory('条目', '?type=method'), '方法')
})

test('a folder row reports kind 条目; the other kinds stay in the allowlist', () => {
  assert.deepEqual([...TOPIC_ITEM_KINDS], ['精华', '问答', '讨论', '条目'])
  resetTopicAllowlist()
  rememberTopicCatalog({ items: [{ slug: 'agent-engineering', steps: [] }] })
  assert.deepEqual(topicItemOpenEvent({ topic: 'agent-engineering', kind: '条目', isPick: 'true', rank: '2', title: '合成答案', category: '群友讨论' }), {
    name: 'topic_item_open', data: { topic: 'agent-engineering', kind: '条目', is_pick: true, title: '合成答案', category: '群友讨论', rank: 2, is_admin: false },
  })
})

test('/topics?filter=picks is the 推荐 list; /knowledge and /k/<id> are not pages', () => {
  assert.equal(picksHref(), '/topics?filter=picks')
  assert.deepEqual(parseRoute('/topics', '?filter=picks'), { page: 'picks', id: '' })
  assert.equal(parseRoute('/knowledge', '?q=x').page, 'notfound')
  assert.equal(parseRoute('/k/k1', '').page, 'notfound')
})

const win = new Window({ url: 'http://127.0.0.1:4319/topics?filter=picks' })
const install = (key: string, value: unknown) => {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
}
install('window', win)
install('document', win.document)
install('HTMLElement', win.HTMLElement)
install('Element', win.Element)
install('Node', win.Node)
install('navigator', win.navigator)
install('location', win.location)
install('history', win.history)
install('MutationObserver', win.MutationObserver)
install('DocumentFragment', win.DocumentFragment)
install('getComputedStyle', win.getComputedStyle.bind(win))
install('requestAnimationFrame', (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0))
install('cancelAnimationFrame', (id: number) => win.clearTimeout(id))
install('IS_REACT_ACT_ENVIRONMENT', true)

const entry = (id: string, featured: boolean) => ({
  id, title: `合成答案 ${id}`, conclusion: `合成结论 ${id}`, points: [], type: 'method', discussion: null,
  topic: null, step: null, stepName: null, asOf: '2026-10-01', mayExpire: false, featured, sourceIds: ['c'.repeat(24)], relatedIds: [], createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-02T00:00:00Z',
})
const ENTRIES = [entry('e1', true), entry('e2', false), entry('knowledge-k1', true), entry('e4', false)]
const requests: string[] = []
const g = globalThis as typeof globalThis & { fetch: typeof fetch }
g.fetch = (async (url: string) => {
  const target = new URL(String(url), 'http://127.0.0.1:4319')
  requests.push(target.pathname + target.search)
  if (target.pathname === '/api/public/entries') return Response.json({ items: ENTRIES, total: ENTRIES.length, page: 1, pageSize: 50 })
  return new Response('{"error":"no"}', { status: 404, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { PicksPage, PICKS_QUERY } = await vite.ssrLoadModule('/src/public/PicksPage.tsx') as { PicksPage: () => unknown; PICKS_QUERY: string }

async function flush() {
  for (let i = 0; i < 20; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function render(href: string, component: (props: never) => unknown, props: Record<string, unknown> = {}) {
  win.history.replaceState(null, '', href)
  requests.length = 0
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(component as never, props)) })
  await flush()
  return async () => { await act(async () => { root.unmount() }); host.remove() }
}

describe('the 推荐 list', { concurrency: 1 }, () => {
  test('picksHref() opens a list of only the featured answers, read from the entries list', async () => {
    const unmount = await render(picksHref(), PicksPage)
    assert.match(document.querySelector('h1')?.textContent ?? '', /推荐/)
    const links = [...document.querySelectorAll('a')].map(link => link.getAttribute('href'))
    assert.deepEqual(links.filter(href => href?.startsWith('/a/')), ['/a/e1', '/a/knowledge-k1'])
    assert.ok(links.includes('/entries'), 'the rest of the catalog is one link away')
    assert.deepEqual(requests, [PICKS_QUERY])
    assert.equal(new URL(PICKS_QUERY, 'http://x').searchParams.has('featured'), false, 'the list API has no featured filter; the page keeps the featured ones')
    assert.doesNotMatch(document.body.textContent ?? '', /精华/)
    assert.equal(location.pathname + location.search, '/topics?filter=picks')
    await unmount()
  })
})

after(async () => { await vite.close(); await win.happyDOM.abort() })
