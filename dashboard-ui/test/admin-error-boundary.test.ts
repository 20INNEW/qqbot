/** #1429: a render error replaces only the section (sidebar stays) with its own copy; a repeated chunk failure gets a clear refresh button; a reload returns to the section. */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'

const win = new Window({ url: 'https://site.example/admin' })
const install = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'sessionStorage', 'location', 'history', 'MutationObserver', 'DocumentFragment'])
  install(key, (win as unknown as Record<string, unknown>)[key])
install('IS_REACT_ACT_ENVIRONMENT', true)
let reloads = 0
Object.defineProperty(win.location, 'reload', { configurable: true, value: () => { reloads++ } })

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true }, appType: 'custom', logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
after(() => vite.close())
const { act, createElement: h } = await import('react')
const { createRoot } = await import('react-dom/client')
const { ChunkErrorBoundary } = await vite.ssrLoadModule('/src/components/site/ChunkErrorBoundary.tsx') as typeof import('../src/components/site/ChunkErrorBoundary.tsx')
const { RELOAD_KEY } = await import('../src/chunk-error.ts')

const Boom = ({ error }: { error: Error }): never => { throw error }
const realError = console.error
const mount = async (error: Error | null, resetKey = 'a') => {
  const host = win.document.createElement('div')
  win.document.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  const show = (err: Error | null, key: string) => act(async () => {
    root.render(h('div', null, h('nav', null, '侧栏'), h('main', null, h(ChunkErrorBoundary, { resetKey: key }, err ? h(Boom, { error: err }) : h('p', null, '栏目内容')))))
  })
  await show(error, resetKey)
  return { host, show }
}

test('an ordinary render error says the section failed, keeps the sidebar and offers retry', async () => {
  console.error = () => {}
  const { host, show } = await mount(new TypeError("Cannot read properties of null (reading 'text')"))
  console.error = realError
  const alert = host.querySelector('[role=alert]')!
  assert.equal(alert.getAttribute('data-failure'), 'render')
  assert.match(alert.textContent!, /这个栏目出错了/)
  assert.doesNotMatch(alert.textContent!, /页面文件没能下载/)
  assert.equal(host.querySelector('nav')?.textContent, '侧栏', 'the sidebar is still there')
  assert.ok([...alert.querySelectorAll('button')].some(b => b.textContent === '重试'))
  await show(null, 'b') // moving to another section clears the error
  assert.equal(host.querySelector('[role=alert]'), null)
  assert.equal(host.querySelector('main')?.textContent, '栏目内容')
})

test('a chunk failure after the auto reload was spent shows a prominent refresh button instead of looping', async () => {
  win.sessionStorage.setItem(RELOAD_KEY, String(Date.now()))
  console.error = () => {}
  const { host } = await mount(new TypeError('Failed to fetch dynamically imported module: https://x/a.js'))
  console.error = realError
  assert.equal(reloads, 0, 'no second automatic reload')
  const alert = host.querySelector('[role=alert]')!
  assert.equal(alert.getAttribute('data-failure'), 'chunk')
  assert.match(alert.textContent!, /已经自动刷新过一次/)
  const button = [...alert.querySelectorAll('button')].find(b => b.textContent === '刷新页面')!
  await act(async () => { button.click() })
  assert.equal(reloads, 1, 'the button reloads')
})

test('the first chunk failure reloads automatically', async () => {
  win.sessionStorage.removeItem(RELOAD_KEY)
  console.error = () => {}
  await mount(new TypeError('error loading dynamically imported module'))
  console.error = realError
  assert.equal(reloads, 2)
})

test('the admin shell keeps the section in the URL and its content sits inside the section boundary', async () => {
  const { adminSearchForTab, adminSectionFromSearch } = await import('../src/admin/metrics-client.ts')
  assert.equal(adminSearchForTab('knowledge', ''), '?section=knowledge')
  assert.equal(adminSearchForTab('knowledge', '?tab=qa&range=7&x=1'), '?x=1&section=knowledge')
  assert.equal(adminSearchForTab('discussions', '?section=knowledge'), '', 'home carries nothing')
  assert.equal(adminSearchForTab('data', '?section=knowledge'), '?tab=overview&range=7')
  assert.equal(adminSectionFromSearch('?section=knowledge'), 'knowledge')
  assert.equal(adminSectionFromSearch('?section=nope'), null)
})

test('retry asks for the section data again and the section recovers once fresh data arrives', async () => {
  const Rows = ({ items }: { items: ({ text: string } | null)[] }) => h('ul', null, items.map((item, i) => h('li', { key: i }, item!.text)))
  const host = win.document.createElement('div')
  win.document.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  let retries = 0
  const render = (items: ({ text: string } | null)[]) => act(async () => {
    root.render(h(ChunkErrorBoundary, { resetKey: 'knowledge', resetOn: [items], onRetry: () => { retries++ } }, h(Rows, { items })))
  })
  const bad = [null], good = [{ text: '新数据' }]
  console.error = () => {}
  await render(bad)
  const retry = () => [...host.querySelectorAll('button')].find(b => b.textContent === '重试')!
  await act(async () => { retry().click() })
  console.error = realError
  assert.equal(retries, 1, 'retry reloads the data instead of re-rendering the old rows')
  assert.ok(host.querySelector('[role=alert]'), 'the same bad data still fails: the error stays, no blank flash')
  await render(good) // the reload brought good rows
  assert.equal(host.querySelector('[role=alert]'), null)
  assert.equal(host.querySelector('li')?.textContent, '新数据')
})

test('an unknown ?section= is dropped so the address reads /admin', async () => {
  const { adminSearchWithoutBadSection } = await import('../src/admin/metrics-client.ts')
  assert.equal(adminSearchWithoutBadSection('?section=bogus'), '')
  assert.equal(adminSearchWithoutBadSection('?section=bogus&x=1'), '?x=1')
  assert.equal(adminSearchWithoutBadSection('?section='), '')
  assert.equal(adminSearchWithoutBadSection('?section=knowledge'), null)
  assert.equal(adminSearchWithoutBadSection('?x=1'), null)
})
