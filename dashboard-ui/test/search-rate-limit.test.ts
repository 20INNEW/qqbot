/** #684: one search request, and HTTP 429 on any search box shows the rate-limit sentence instead of 没找到 or 连不上. */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'

const win = new Window({ url: 'https://site.example/search?q=合成词' })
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
for (const name of ['Event', 'CustomEvent', 'KeyboardEvent', 'FocusEvent', 'MouseEvent', 'PointerEvent', 'InputEvent', 'SVGElement', 'HTMLDivElement', 'HTMLButtonElement', 'ResizeObserver', 'IntersectionObserver'] as const) {
  const value = (win as unknown as Record<string, unknown>)[name]
  if (value) install(name, value)
}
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
const events: { name: string; data?: Record<string, unknown> }[] = []
type Mode = 'ok' | '429' | 'network'
let mode: Mode = 'ok'
const emptyShapes: Record<string, unknown> = {
  '/api/public/search': {
    entries: { items: [], total: 0, page: 1, pageSize: 20 },
    qa: { items: [], total: 0, page: 1, pageSize: 5 },
    knowledge: { items: [], total: 0, page: 1, pageSize: 5 },
    interviews: { items: [], total: 0 },
  },
}
const SEARCH_APIS = ['/api/public/search', '/api/public/knowledge', '/api/public/conversations', '/api/public/interviews', '/api/public/entries']
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}
g.fetch = async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://site.example')
  calls.push(url.pathname + url.search)
  if (url.pathname === '/api/auth/me') return json({ loggedIn: false })
  if (url.pathname === '/api/public/topics') return json({ items: [] })
  if (SEARCH_APIS.includes(url.pathname) && url.searchParams.get('view') !== 'recurring') {
    if (mode === '429') return json({ error: '请求过于频繁，请稍后重试' }, 429)
    if (mode === 'network') throw new TypeError('offline')
    return json(emptyShapes[url.pathname] ?? { items: [], total: 0 })
  }
  return json({ items: [], total: 0 })
}
g.umami = { track: (name: string, data?: Record<string, unknown>) => { events.push({ name, data }) } }

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const load = async (file: string, name: string) => (await vite.ssrLoadModule(file) as Record<string, unknown>)[name] as (props: never) => unknown
const SearchPage = await load('/src/public/SearchPage.tsx', 'SearchPage')
const QaPage = await load('/src/public/QaPage.tsx', 'QaPage')
const InterviewsPage = await load('/src/public/InterviewsPage.tsx', 'InterviewsPage')
const LibraryPage = await load('/src/public/LibraryPage.tsx', 'LibraryPage')
const CommandPalette = await load('/src/public/CommandPalette.tsx', 'CommandPalette')

const settle = async () => { for (let i = 0; i < 30; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
async function mount(href: string, component: (props: never) => unknown, props: Record<string, unknown> = {}) {
  history.replaceState(null, '', href)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(component as never, props)) })
  await settle()
  return async () => { await act(async () => { root.unmount() }); host.remove() }
}

const QUERY = '合成词'
// Every search box: where it lives, what renders it, and which API it calls.
const BOXES: { location: string; href: string; component: (props: never) => unknown; props?: Record<string, unknown>; api: string; empty: RegExp }[] = [
  { location: 'search', href: `/search?q=${encodeURIComponent(QUERY)}`, component: SearchPage, api: '/api/public/search?', empty: /没找到/ },
  { location: 'discussions', href: `/discussions?q=${encodeURIComponent(QUERY)}`, component: QaPage, props: { id: '' }, api: '/api/public/conversations?', empty: /没找到「合成词」相关的/ },
  { location: 'interviews', href: `/interviews?q=${encodeURIComponent(QUERY)}`, component: InterviewsPage, props: { id: '' }, api: '/api/public/interviews?', empty: /没有匹配的面经/ },
  { location: 'picks', href: `/entries?q=${encodeURIComponent(QUERY)}`, component: LibraryPage, api: '/api/public/entries?', empty: /没找到「合成词」相关的答案/ },
]

for (const box of BOXES) {
  test(`${box.location}: 429 shows 搜得太快了 / 歇几秒再搜 and reports only the location`, async () => {
    mode = '429'
    events.length = 0
    const unmount = await mount(box.href, box.component, box.props)
    try {
      const text = document.body.textContent ?? ''
      assert.match(text, /搜得太快了/)
      assert.match(text, /歇几秒再搜/)
      for (const wrong of ['没找到', '没有匹配', '连不上', '夹夹打了个盹', '请求过于频繁', '上一次成功加载', '几分钟', '稍等']) assert.equal(text.includes(wrong), false, wrong)
      assert.equal(document.querySelectorAll('h3').length, 1)
      const limited = events.filter(event => event.name === 'search_rate_limited')
      assert.equal(limited.length, 1, JSON.stringify(events))
      assert.deepEqual(limited[0].data, { location: box.location, is_admin: false })
      assert.doesNotMatch(JSON.stringify(limited), new RegExp(QUERY))
      assert.equal(events.some(event => event.name === '站内搜索'), false)
    } finally { await unmount() }
  })

  test(`${box.location}: no results and network errors keep their own wording`, async () => {
    mode = 'ok'
    events.length = 0
    let unmount = await mount(box.href, box.component, box.props)
    try {
      const text = document.body.textContent ?? ''
      assert.match(text, box.empty)
      assert.equal(text.includes('搜得太快了'), false)
      assert.equal(events.some(event => event.name === 'search_rate_limited'), false)
    } finally { await unmount() }
    mode = 'network'
    unmount = await mount(box.href, box.component, box.props)
    try {
      const text = document.body.textContent ?? ''
      assert.equal(text.includes('搜得太快了'), false)
      assert.equal(text.includes('歇几秒再搜'), false)
      if (box.location !== 'search') assert.match(text, /夹夹打了个盹，暂时连不上/)
      assert.equal(events.some(event => event.name === 'search_rate_limited'), false)
    } finally { await unmount() }
  })
}

async function typeInPalette(value: string) {
  const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, value)
    input.dispatchEvent(new win.Event('input', { bubbles: true }))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
  await settle()
}

test('header: 429 in the top-bar search shows 搜得太快了 / 歇几秒再搜 and reports header', async () => {
  mode = '429'
  events.length = 0
  const unmount = await mount('/', CommandPalette, { open: true, onOpenChange() {}, links: [] })
  try {
    await typeInPalette(QUERY)
    const text = document.body.textContent ?? ''
    assert.match(text, /搜得太快了/)
    assert.match(text, /歇几秒再搜/)
    assert.equal(text.includes('没有匹配'), false)
    assert.equal(text.includes('连不上'), false)
    const limited = events.filter(event => event.name === 'search_rate_limited')
    assert.equal(limited.length, 1, JSON.stringify(events))
    assert.deepEqual(limited[0].data, { location: 'header', is_admin: false })
  } finally { await unmount() }
})

test('header: a search without hits keeps its own wording', async () => {
  mode = 'ok'
  events.length = 0
  const unmount = await mount('/', CommandPalette, { open: true, onOpenChange() {}, links: [] })
  try {
    await typeInPalette(QUERY)
    const text = document.body.textContent ?? ''
    assert.match(text, /在答案里搜「合成词」/)
    assert.equal(text.includes('搜得太快了'), false)
    assert.equal(events.some(event => event.name === 'search_rate_limited'), false)
  } finally { await unmount() }
})

test('ten searches each call /api/public/search once and do not show the rate-limit sentence', async () => {
  mode = 'ok'
  for (let i = 0; i < 10; i++) {
    calls.length = 0
    const unmount = await mount(`/search?q=${encodeURIComponent(`词${i}`)}`, SearchPage)
    try {
      const searchCalls = calls.filter(url => url.startsWith('/api/public/search?'))
      assert.equal(searchCalls.length, 1, calls.join(' '))
      assert.equal(calls.some(url => /\/api\/public\/(?:entries|conversations|knowledge|interviews)\?/.test(url)), false)
      const text = document.body.textContent ?? ''
      assert.equal(text.includes('搜得太快了'), false)
      assert.match(text, /没找到/)
    } finally { await unmount() }
  }
})

test.after(async () => { await vite.close() })
