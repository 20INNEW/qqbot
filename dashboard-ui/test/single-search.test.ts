/** #898: one search box. Whatever is typed on /search or in the Ctrl K palette lands on /search?q=;
 * the palette no longer offers 「在原始讨论里搜」, and a remembered search falls back to /search too. */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'

const win = new Window({ url: 'https://site.example/search' })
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
for (const name of ['Event', 'CustomEvent', 'KeyboardEvent', 'FocusEvent', 'MouseEvent', 'PointerEvent', 'InputEvent', 'SVGElement', 'HTMLDivElement', 'HTMLButtonElement', 'HTMLFormElement', 'ResizeObserver', 'IntersectionObserver'] as const) {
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

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}
g.fetch = async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://site.example')
  if (url.pathname === '/api/auth/me') return json({ loggedIn: false })
  return json({ items: [], total: 0 })
}
g.umami = { track() {} }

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
const SearchBox = await load('/src/public/SearchBox.tsx', 'SearchBox')
const CommandPalette = await load('/src/public/CommandPalette.tsx', 'CommandPalette')

const settle = async () => { for (let i = 0; i < 20; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
async function mount(href: string, component: (props: never) => unknown, props: Record<string, unknown> = {}) {
  history.replaceState(null, '', href)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(component as never, props)) })
  await settle()
  return async () => { await act(async () => { root.unmount() }); host.remove() }
}
async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, value)
    input.dispatchEvent(new win.Event('input', { bubbles: true }))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) })
  await settle()
}
const here = () => location.pathname + location.search
const options = () => [...document.querySelectorAll('[role="option"]')].map(li => li.textContent ?? '')

test.after(async () => { await vite.close() })

test('the /search box has no scope menu; submit lands on /search?q=', async () => {
  localStorage.clear()
  const unmount = await mount('/search', SearchBox)
  try {
    assert.equal(document.querySelector('[aria-label="搜索范围"]'), null, 'no 全部 / 原始讨论 / 面经 menu')
    assert.equal(document.querySelectorAll('form[role="search"] button').length, 1, 'only the 搜索 button')
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!
    assert.equal(input.placeholder, '搜答案、原始讨论和面经，比如：什么时候该用多 agent')
    await typeInto(input, '多 agent')
    await act(async () => { input.form!.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })) })
    assert.equal(here(), '/search?q=%E5%A4%9A+agent')
  } finally { await unmount() }
})

test('the palette offers 在答案里搜 and 让夹夹回答 only; nothing points at /discussions?q=', async () => {
  localStorage.clear()
  const unmount = await mount('/', CommandPalette, { open: true, onOpenChange() {}, links: [] })
  try {
    const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!
    await typeInto(input, '多 agent')
    const labels = options()
    assert.equal(labels.some(text => text.includes('在原始讨论里搜')), false, labels.join(' | '))
    assert.ok(labels.some(text => text.includes('在答案里搜「多 agent」')), labels.join(' | '))
    await act(async () => { input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    assert.equal(here(), '/search?q=%E5%A4%9A+agent')
  } finally { await unmount() }
})

test('a remembered search opens /search', async () => {
  localStorage.setItem('qqbot.recentSearches', JSON.stringify(['上下文']))
  const unmount = await mount('/', CommandPalette, { open: true, onOpenChange() {}, links: [] })
  try {
    const labels = options()
    assert.ok(labels.some(text => text.includes('上下文')), labels.join(' | '))
    const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!
    await act(async () => { input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    assert.equal(here(), '/search?q=%E4%B8%8A%E4%B8%8B%E6%96%87')
  } finally { await unmount(); localStorage.clear() }
})
