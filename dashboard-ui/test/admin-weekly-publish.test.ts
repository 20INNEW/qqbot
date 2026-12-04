/** Admin data page, 每周精选待发布 (#1208): a draft is a pending row; the preview is the public page's component on the server's view; publish and withdraw post and refresh. */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { WEEKLY_PUBLISH_PATH, canPublish, canWithdraw, isWeeklyPublishList, weeklyPreviewPath, type WeeklyPublishRow } from '../src/admin/weekly-publish.ts'

const AS_OF = '2026-10-27T01:00:00.000Z'
const row = (week: string, over: Partial<WeeklyPublishRow> = {}): WeeklyPublishRow => ({
  week, state: 'pending', generatedAt: '2026-10-26T01:00:00.000Z', publishable: true,
  summary: { title: `${week} 的精选`, count: 2 },
  preview: { week, weekEnd: '2026-10-25', title: `${week} 的精选`, intro: '群友1问了两个问题。', generatedAt: '2026-10-26', items: [{ title: 'RAG 切块', summary: '群友1的做法。', path: '/qa/0123abcd-rag' }, { title: '评测集', summary: '抽样。', path: '/a/0f1e2d3c-4b5a-4968-8776-655443322110-eval' }] },
  ...over,
})

test('the list guard checks the shape; publish and withdraw are offered by state', () => {
  assert.equal(isWeeklyPublishList({ items: [row('2026-10-19')] }), true)
  assert.equal(isWeeklyPublishList({ items: [{ ...row('2026-10-19'), state: 'public' }] }), false)
  assert.equal(isWeeklyPublishList({ items: [{ ...row('2026-10-19'), week: 'x' }] }), false)
  assert.equal(isWeeklyPublishList({}), false)
  assert.equal(weeklyPreviewPath('2026-10-19'), '/api/admin/weekly-publish?week=2026-10-19')
  const offers = (state: WeeklyPublishRow['state'], publishable = true) => [canPublish(row('2026-10-19', { state, publishable })), canWithdraw(row('2026-10-19', { state, publishable }))]
  assert.deepEqual(offers('pending'), [true, false])
  assert.deepEqual(offers('published'), [false, true])
  assert.deepEqual(offers('withdrawn'), [true, false])
  assert.deepEqual(offers('pending', false), [false, false], 'a draft that failed the scan cannot be published')
})

const NOW = new Date(AS_OF)
const win = new Window({ url: 'http://127.0.0.1:4319/admin?tab=content&range=7' })
const g = globalThis as typeof globalThis & Record<string, unknown>
const install = (key: string, value: unknown) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }) }
install('window', win)
install('document', win.document)
install('HTMLElement', win.HTMLElement)
install('HTMLAnchorElement', win.HTMLAnchorElement)
install('Element', win.Element)
install('Node', win.Node)
for (const name of ['HTMLFormElement', 'HTMLSelectElement', 'HTMLInputElement', 'HTMLButtonElement', 'PointerEvent', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'SVGElement', 'ShadowRoot']) install(name, (win as unknown as Record<string, unknown>)[name])
install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
Object.assign(win.HTMLElement.prototype, { scrollIntoView() {}, hasPointerCapture: () => false, setPointerCapture() {}, releasePointerCapture() {} })
install('DocumentFragment', win.DocumentFragment)
install('MutationObserver', win.MutationObserver)
install('getComputedStyle', win.getComputedStyle.bind(win))
install('requestAnimationFrame', (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0))
install('cancelAnimationFrame', (id: number) => win.clearTimeout(id))
install('IS_REACT_ACT_ENVIRONMENT', true)
Object.defineProperty(win.document, 'visibilityState', { value: 'visible', configurable: true })
win.matchMedia = ((query: string) => ({
  matches: false, media: query, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false },
})) as typeof win.matchMedia



let rows: WeeklyPublishRow[] = []
const posts: Record<string, unknown>[] = []

g.fetch = (async (url: string, init?: RequestInit) => {
  const target = new URL(String(url), 'http://127.0.0.1')
  if (target.pathname !== WEEKLY_PUBLISH_PATH) return Response.json({ error: 'nope' }, { status: 404 })
  if (init?.method === 'POST') {
    const body = JSON.parse(String(init.body)) as { week: string; action: 'publish' | 'withdraw' }
    posts.push(body)
    const found = rows.find(r => r.week === body.week)!
    found.state = body.action === 'publish' ? 'published' : 'withdrawn'
    return Response.json({ items: [found] })
  }
  const week = target.searchParams.get('week')
  if (week) return Response.json({ items: rows.filter(r => r.week === week) })
  return Response.json({ items: rows.map(({ preview: _preview, ...rest }) => rest) })
}) as typeof fetch

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  cacheDir: mkdtempSync(path.join(tmpdir(), 'admin-weekly-vite-')),
  optimizeDeps: { include: ['react-day-picker', 'react-day-picker/locale'] },
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
await vite.ssrLoadModule('/src/components/site/RangeCalendar.tsx')
const { DataPage } = await vite.ssrLoadModule('/src/admin/DataPage.tsx') as { DataPage: (props: { now?: Date }) => unknown }
after(() => vite.close())

const button = (host: HTMLElement, label: string) => {
  const found = [...host.querySelectorAll('button')].find(node => node.textContent === label || node.getAttribute('aria-label') === label)
  assert.ok(found, label)
  return found as HTMLElement
}

async function mount() {
  win.happyDOM.setURL('http://127.0.0.1:4319/admin?tab=content&range=7')
  posts.length = 0
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(DataPage, { now: NOW })) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  return { host, async unmount() { await act(async () => { root.unmount() }); host.remove() } }
}

test('the card lists pending and public weeks; a draft is previewed as the public page, then published, then withdrawn', async () => {
  rows = [row('2026-10-19'), row('2026-10-12', { state: 'published' })]
  const view = await mount()
  try {
    const card = view.host.querySelector('[data-card=weekly-publish]')
    assert.ok(card)
    assert.equal(card.getAttribute('data-tone'), 'ready')
    assert.equal(card.querySelectorAll('[data-weekly-row]').length, 2)
    assert.equal(card.querySelector('[data-weekly-row="2026-10-19"] [data-state]')?.textContent, '待发布')
    assert.equal(card.querySelector('[data-weekly-row="2026-10-12"] [data-state]')?.textContent, '公开中')
    assert.equal(card.querySelector('[data-weekly-preview]'), null, 'no preview body until asked')

    await act(async () => { button(view.host, '预览 2026-10-19').click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    const preview = view.host.querySelector('[data-weekly-preview="2026-10-19"]')
    assert.ok(preview)
    assert.ok(preview.querySelector('article h1'), 'the public WeeklyArticle component')
    assert.match(preview.textContent ?? '', /群友1问了两个问题/)
    assert.equal(preview.querySelectorAll('ol > li').length, 2)
    assert.ok(preview.querySelector('a[href="/qa/0123abcd-rag"]'))
    assert.equal([...view.host.querySelectorAll('button')].some(b => b.textContent === '撤回发布'), false, 'a pending week has nothing to withdraw')
    await act(async () => { button(view.host, '发布').click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    assert.deepEqual(posts, [{ week: '2026-10-19', action: 'publish', generatedAt: '2026-10-26T01:00:00.000Z' }])
    assert.equal(view.host.querySelector('[data-weekly-row="2026-10-19"] [data-state]')?.textContent, '公开中')
    await act(async () => { button(view.host, '撤回发布').click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    assert.deepEqual(posts.map(p => p.action), ['publish', 'withdraw'])
    assert.equal(view.host.querySelector('[data-weekly-row="2026-10-19"] [data-state]')?.textContent, '已撤回')
  } finally { await view.unmount() }
})

test('a draft that failed the scan has no preview and no publish button', async () => {
  rows = [row('2026-10-19', { publishable: false, summary: undefined, preview: undefined })]
  const view = await mount()
  try {
    const card = view.host.querySelector('[data-card=weekly-publish]')!
    assert.match(card.textContent ?? '', /没通过脱敏检查/)
    await act(async () => { button(view.host, '预览 2026-10-19').click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    assert.equal([...view.host.querySelectorAll('button')].some(b => b.textContent === '发布'), false)
  } finally { await view.unmount() }
})

test('no generated drafts is an empty state, not an error', async () => {
  rows = []
  const view = await mount()
  try {
    const card = view.host.querySelector('[data-card=weekly-publish]')!
    assert.equal(card.getAttribute('data-tone'), 'zero')
    assert.match(card.textContent ?? '', /还没有生成好的每周精选/)
  } finally { await view.unmount() }
})
