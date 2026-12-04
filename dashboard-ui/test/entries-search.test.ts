/** #595: /entries reads q from the URL, and a link without q stays the full list. */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'

const win = new Window({ url: 'https://site.example/entries' })
const g = globalThis as typeof globalThis & Record<string, unknown>
const install = (key: string, value: unknown) => {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
}
install('window', win)
install('document', win.document)
install('HTMLElement', win.HTMLElement)
install('HTMLInputElement', win.HTMLInputElement)
install('Element', win.Element)
install('Node', win.Node)
install('localStorage', win.localStorage)
install('sessionStorage', win.sessionStorage)
install('location', win.location)
install('history', win.history)
install('navigator', win.navigator)
install('MutationObserver', win.MutationObserver)
install('DocumentFragment', win.DocumentFragment)
install('getComputedStyle', win.getComputedStyle.bind(win))
install('requestAnimationFrame', (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0))
install('cancelAnimationFrame', (id: number) => win.clearTimeout(id))
install('IS_REACT_ACT_ENVIRONMENT', true)
const media = () => ({
  matches: false, media: '', onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false },
})
g.matchMedia = media
win.matchMedia = media as typeof win.matchMedia

const calls: string[] = []
const entry = (id: string, title: string, topicId: string | null = null) => ({
  id, title, conclusion: '合成结论', points: [], type: 'method', discussion: null,
  topic: topicId ? { id: topicId, name: topicId } : null, step: null, stepName: null, asOf: '2026-09-13', mayExpire: false, featured: false,
  sourceIds: [], relatedIds: [], createdAt: '2026-09-13T00:00:00Z', updatedAt: '2026-09-30T02:00:00Z',
})
const topic = (id: string, name: string, entryCount: number, steps: { index: number; name: string; count: number }[] = []) => ({
  id, slug: id, name, intro: '', steps, entryCount,
})
const topics = {
  items: [topic('agent-engineering', 'Agent 工程', 2, [{ index: 0, name: '设计', count: 2 }]), topic('coding-tools', '编程工具', 4)],
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}
g.fetch = async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://site.example')
  calls.push(url.pathname + url.search)
  if (url.pathname === '/api/auth/me') return json({ loggedIn: false })
  if (url.pathname === '/api/public/topics' && url.searchParams.has('id')) return json({ items: [{ id: 'agent-engineering', name: 'Agent 工程', intro: '', steps: [{ index: 0, name: '设计', entries: [] }], unstepped: [] }] })
  if (url.pathname === '/api/public/topics') return json(topics)
  if (url.pathname === '/api/public/entries') {
    const q = url.searchParams.get('q')
    const topicId = url.searchParams.get('topic')
    const matched = !q ? [entry('a', '全部之一', 'agent-engineering'), entry('b', '全部之二', 'coding-tools')]
      : q === '没有' ? [] : [entry('hit', `${q} 相关`, 'agent-engineering')]
    const items = topicId ? matched.filter(row => row.topic?.id === topicId) : matched
    const body = { items, total: items.length, page: 1, pageSize: 24 }
    if (!q) return json(body)
    const topicCounts = q === '没有' ? {} : { 'agent-engineering': 1 }
    return json({ ...body, topicCounts })
  }
  return json({ items: [] })
}

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { LibraryPage } = await vite.ssrLoadModule('/src/public/LibraryPage.tsx') as { LibraryPage: () => unknown }

async function mount(href: string) {
  history.replaceState(null, '', href)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(LibraryPage)) })
  return async () => { await act(async () => { root.unmount() }); host.remove() }
}
const box = () => document.querySelector('#lib-q') as HTMLInputElement
const entryCalls = () => calls.filter(url => url.startsWith('/api/public/entries'))
const titles = () => [...document.querySelectorAll('a[href^="/a/"]')].map(node => node.textContent ?? '')
const folderText = () => [...document.querySelectorAll('[aria-label="按专题看"] button')].map(node => (node.textContent ?? '').replace(/\s+/g, ''))

async function shown(href: string, check: () => void | Promise<void>) {
  calls.length = 0
  const unmount = await mount(href)
  try { await check() } finally { await unmount() }
}

test('opening /entries?q= pre-fills the box and the folders show hit counts (#595)', async () => {
  await shown('/entries?q=Agent', () => {
    assert.equal(box().value, 'Agent')
    assert.equal(box().placeholder, '在答案里搜索')
    assert.equal(new URL(location.href).searchParams.get('q'), 'Agent')
    const hit = entryCalls().map(url => new URL(url, 'https://site.example'))
    assert.ok(hit.some(url => url.searchParams.get('q') === 'Agent' && url.searchParams.get('topic') === null), entryCalls().join(' '))
    assert.ok(titles().some(text => text.includes('Agent 相关')))
    assert.equal(titles().some(text => text.includes('全部之一')), false)
    assert.deepEqual(folderText(), ['全部', 'Agent工程1', '编程工具0'])
  })
})

test('opening /entries without q requests the full list and the folders show totals (#595)', async () => {
  await shown('/entries', () => {
    assert.equal(box().value, '')
    assert.equal(box().placeholder, '在答案里搜索')
    assert.equal(new URL(location.href).searchParams.get('q'), null)
    const hit = entryCalls().map(url => new URL(url, 'https://site.example'))
    assert.ok(hit.length > 0, 'the list is requested')
    assert.ok(hit.every(url => !url.searchParams.has('q')), entryCalls().join(' '))
    assert.ok(titles().some(text => text.includes('全部之一')))
    assert.deepEqual(folderText(), ['全部', 'Agent工程2', '编程工具4'])
  })
})

test('a search with no hits shows 0 on every folder (#595)', async () => {
  await shown('/entries?q=没有', () => {
    assert.equal(box().value, '没有')
    assert.equal(titles().length, 0)
    assert.match(document.body.textContent ?? '', /没找到「没有」/)
    assert.deepEqual(folderText(), ['全部', 'Agent工程0', '编程工具0'])
  })
})

test('editing the search box writes q into the URL, and clearing removes it (#595)', async () => {
  await shown('/entries?topic=agent-engineering', async () => {
    assert.equal(box().value, '')
    assert.equal(new URL(location.href).searchParams.has('q'), false)
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    const before = calls.length
    await act(async () => {
      set.call(box(), 'Go')
      box().dispatchEvent(new win.Event('input', { bubbles: true }))
    })
    const added = calls.slice(before)
    assert.equal(box().value, 'Go')
    assert.equal(new URL(location.href).searchParams.get('q'), 'Go')
    assert.equal(new URL(location.href).searchParams.get('topic'), 'agent-engineering')
    const filtered = added.filter(url => url.startsWith('/api/public/entries')).map(url => new URL(url, 'https://site.example'))
    assert.ok(filtered.some(url => url.searchParams.get('q') === 'Go' && url.searchParams.get('topic') === 'agent-engineering'), added.join(' '))
    assert.deepEqual(folderText(), ['全部', 'Agent工程1', '编程工具0'])
    await act(async () => { document.querySelector('button[aria-label="清空"]')?.dispatchEvent(new win.MouseEvent('click', { bubbles: true })) })
    assert.equal(box().value, '')
    assert.equal(new URL(location.href).searchParams.has('q'), false)
    assert.equal(new URL(location.href).searchParams.get('topic'), 'agent-engineering')
    assert.deepEqual(folderText(), ['全部', 'Agent工程2', '编程工具4'])
  })
})

test.after(async () => { await vite.close() })
