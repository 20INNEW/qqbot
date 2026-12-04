/** Topic folder rows are answers (#905) and link to /a/; the desktop-only 「全部」 entry (#582). */
import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'

const win = new Window({ url: 'http://127.0.0.1:4319/topics/agent-engineering' })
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

const entry = (id: string, step: number | null, over: Record<string, unknown> = {}) => ({
  id, title: `合成答案 ${id}`, conclusion: `合成结论 ${id}`, points: [], type: 'method', discussion: null,
  topic: { id: 'agent-engineering', name: 'Agent 工程' }, step, stepName: step == null ? null : ['概念', '设计'][step],
  asOf: '2026-10-01', mayExpire: false, featured: id.includes('-0b0a-'), sourceIds: ['c'.repeat(24)], relatedIds: [], createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-02T00:00:00Z', ...over,
})
const ENTRIES = [
  entry('0f0e0d0c-0b0a-4908-8706-050403020100', 1, { path: '/a/0f0e0d0c-0b0a-4908-8706-050403020100-%E7%AD%94%E6%A1%88' }),
  entry('knowledge-k1', 0, { type: 'discussion' }),
  entry('e3', null),
]
const STEPS = [{ index: 0, name: '概念', slug: 'concepts', count: 1 }, { index: 1, name: '设计', slug: 'design', count: 1 }]
let steps = STEPS
const requests: string[] = []
const g = globalThis as typeof globalThis & { fetch: typeof fetch }
g.fetch = (async (url: string) => {
  const target = new URL(String(url), 'http://127.0.0.1:4319')
  requests.push(target.pathname + target.search)
  if (target.pathname === '/api/public/topics' && !target.searchParams.has('id')) {
    return Response.json({ items: [{ id: 'agent-engineering', slug: 'agent-engineering', name: 'Agent 工程', intro: '说明', steps, entryCount: ENTRIES.length, qaCount: 9, knowledgeCount: 9, newThisWeek: 9 }] })
  }
  if (target.pathname === '/api/public/topics') {
    return Response.json({ items: [{ id: 'agent-engineering', name: 'Agent 工程', intro: '说明', steps: steps.map(s => ({ ...s, entries: ENTRIES.filter(e => e.step === s.index) })), unstepped: ENTRIES.filter(e => e.step == null) }] })
  }
  if (target.pathname === '/api/public/entries' && target.searchParams.get('topic') === 'agent-engineering') {
    return Response.json({ items: ENTRIES, total: ENTRIES.length, page: 1, pageSize: 20 })
  }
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
const page = await vite.ssrLoadModule('/src/public/TopicsPage.tsx') as { TopicsPage: (props: { id: string; sub?: string }) => unknown }

async function flush() {
  for (let i = 0; i < 20; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function render(props: { id: string; sub?: string }) {
  win.history.replaceState(null, '', props.sub ? `/topics/${props.id}/${props.sub}` : `/topics/${props.id}`)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(page.TopicsPage, props)) })
  await flush()
  return async () => { await act(async () => { root.unmount() }); host.remove() }
}

const rowLinks = () => [...document.querySelectorAll('ul a')].map(link => link.getAttribute('href') ?? '')

describe('topic folder rows and the mobile sidebar entry', { concurrency: 1 }, () => {
  test('every row is an answer at /a/, with a type chip, and the sidebar 全部 is hidden below lg', async () => {
    steps = STEPS
    requests.length = 0
    const unmount = await render({ id: 'agent-engineering' })
    const folder = document.querySelector('nav[aria-label="子文件夹"]')
    assert.ok(folder)
    assert.match(folder.className, /\bflex\b/)
    assert.doesNotMatch(folder.className, /\bhidden\b/)
    const sidebarAll = [...folder.querySelectorAll('a')].find(link => link.textContent?.includes('全部'))
    assert.ok(sidebarAll)
    assert.match(sidebarAll.className, /\bhidden\b/)
    assert.match(sidebarAll.className, /\blg:flex\b/)
    assert.match(sidebarAll.textContent ?? '', /3/, 'the folder count is the answer count, not Q&A + 精华')
    assert.deepEqual([...folder.querySelectorAll('a')].slice(1).map(link => link.getAttribute('href')), ['/topics/agent-engineering/concepts', '/topics/agent-engineering/design'])
    assert.equal(document.querySelector('[role="tablist"]'), null, 'no 全部 / 精华 / 问答 / 讨论 filter')
    const rows = rowLinks()
    assert.equal(rows.length, 3)
    assert.ok(rows.every(href => href.startsWith('/a/')), rows.join(' '))
    assert.ok(rows.includes('/a/0f0e0d0c-0b0a-4908-8706-050403020100-%E7%AD%94%E6%A1%88'), 'an answer with a path links to its canonical address')
    assert.ok(rows.includes('/a/knowledge-k1'), 'a migrated 精华 is an answer row, not /k/')
    assert.equal(rows.some(href => href.startsWith('/k/') || href.startsWith('/qa/') || href.startsWith('/discussions')), false)
    const first = document.querySelector('ul a') as HTMLElement
    assert.equal(first.dataset.topicTrack, 'item')
    assert.equal(first.dataset.topicKind, '条目')
    assert.equal(first.dataset.topicPick, 'true')
    assert.equal(first.dataset.topicRank, '1')
    const chip = document.querySelector('ul a span span')
    assert.match(chip?.textContent ?? '', /方法/)
    assert.match(document.body.textContent ?? '', /观点对比/, 'a discussion entry is labelled 观点对比')
    assert.doesNotMatch(document.body.textContent ?? '', /精华/)
    assert.equal(requests.some(url => url.startsWith('/api/public/topic-feed')), false, 'the feed API is not called')
    assert.ok(requests.some(url => url.startsWith('/api/public/entries?') && url.includes('topic=agent-engineering')))
    await unmount()
  })

  test('a subfolder lists the answers of that step from the topic detail', async () => {
    steps = STEPS
    requests.length = 0
    const unmount = await render({ id: 'agent-engineering', sub: 'design' })
    assert.deepEqual(rowLinks(), ['/a/0f0e0d0c-0b0a-4908-8706-050403020100-%E7%AD%94%E6%A1%88'])
    assert.ok(requests.some(url => url === '/api/public/topics?id=agent-engineering'))
    assert.equal(requests.some(url => url.startsWith('/api/public/entries?')), false)
    const current = document.querySelector('nav[aria-label="子文件夹"] a[aria-current]')
    assert.equal(current?.getAttribute('href'), '/topics/agent-engineering/design')
    assert.match(document.querySelector('h1')?.textContent ?? '', /设计/)
    await unmount()
  })

  test('a folder with no children hides the whole sidebar row on small screens', async () => {
    steps = []
    const unmount = await render({ id: 'agent-engineering' })
    const folder = document.querySelector('nav[aria-label="子文件夹"]')
    assert.ok(folder)
    assert.match(folder.className, /\bhidden\b/)
    assert.match(folder.className, /\blg:flex\b/)
    await unmount()
  })

  test('an unknown folder or step is not found', async () => {
    steps = STEPS
    let unmount = await render({ id: 'nope' })
    assert.match(document.body.textContent ?? '', /这里什么都没夹到/)
    await unmount()
    unmount = await render({ id: 'agent-engineering', sub: 'nope' })
    assert.match(document.body.textContent ?? '', /这里什么都没夹到/)
    await unmount()
  })
})

after(async () => { await vite.close() })
