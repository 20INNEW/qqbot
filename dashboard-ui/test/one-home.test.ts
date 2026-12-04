/** #900: there is one home page and one visitor nav. When /api/public/entry-stats fails or answers 0,
 * the navigation is the same list and the home keeps its knowledge blocks, each in its own empty or
 * error state; nothing switches to an older layout. */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { publicNav, parseRoute } from '../src/public/route.ts'
import { headerAction, navFor } from '../src/site-nav.ts'

const win = new Window({ url: 'https://site.example/' })
const g = globalThis as typeof globalThis & Record<string, unknown>
const install = (key: string, value: unknown) => {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
}
install('window', win)
install('document', win.document)
install('HTMLElement', win.HTMLElement)
install('Element', win.Element)
install('Node', win.Node)
install('localStorage', win.localStorage)
install('sessionStorage', win.sessionStorage)
install('location', win.location)
install('history', win.history)
install('MutationObserver', win.MutationObserver)
install('DocumentFragment', win.DocumentFragment)
install('getComputedStyle', win.getComputedStyle.bind(win))
install('requestAnimationFrame', (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0))
install('cancelAnimationFrame', (id: number) => win.clearTimeout(id))
install('IS_REACT_ACT_ENVIRONMENT', true)
const media = (query: string) => ({
  matches: false, media: query, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false },
})
g.matchMedia = media
win.matchMedia = media as typeof win.matchMedia
g.umami = { track() {} }

/** `stats` decides what entry-stats answers; every list answers empty. */
let stats: () => Response = () => new Response('{}', { status: 500 })
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
g.fetch = async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://site.example')
  if (url.pathname === '/api/public/entry-stats') return stats()
  return json({ items: [], total: 0 })
}

test('the visitor nav is one list, whatever entry-stats answers', () => {
  assert.equal(publicNav.length, 0, 'publicNav takes no entries-live flag')
  assert.deepEqual(publicNav(), navFor('visitor'))
  assert.deepEqual(publicNav().map(link => link.label), ['答案', '社区讨论', '话题', '面经', '更新', '关于'])
  assert.deepEqual(navFor('email').map(link => link.label), ['工作台', '答案', '社区讨论', '话题', '面经', '更新'])
  for (const link of [...publicNav(), ...navFor('email')]) assert.notEqual(parseRoute(link.href, '').page, 'notfound', link.href)
  assert.equal(headerAction('email'), null, 'no /ask: it is not a route')
  for (const [path, page] of [['/picks', 'library']] as const) assert.equal(parseRoute(path, '').page, page, `${path} still opens`)
  assert.equal(parseRoute('/', '?view=qa&id=abc').page, 'qa')
  assert.equal(parseRoute('/', '?view=reports&id=w1').page, 'reports')
})

test('the home keeps its knowledge blocks when entry-stats fails, is empty, or counts entries', async () => {
  const vite: ViteDevServer = await createTestServer({
    configFile: path.join(import.meta.dirname, '../vite.config.ts'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
    ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
  })
  try {
    const { act, createElement } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { HomePage } = await vite.ssrLoadModule('/src/public/HomePage.tsx') as { HomePage: (props: never) => unknown }
    const { useEntryStats } = await vite.ssrLoadModule('/src/public/use-entries-live.ts') as { useEntryStats: () => { total: number } | undefined }
    const sections = { interviews: false, reports: false }
    // The same wiring as PublicSite: the hook's answer is only the stats row's input.
    function Home() { return createElement(HomePage, { stats: useEntryStats(), sections } as never) }
    const settle = async () => { for (let i = 0; i < 20; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
    const render = async () => {
      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      await act(async () => { root.render(createElement(Home)) })
      await settle()
      const headings = [...document.querySelectorAll('h1, h2')].map(node => node.textContent ?? '')
      const text = document.body.textContent ?? ''
      await act(async () => { root.unmount() })
      host.remove()
      return { headings, text }
    }
    const cases: [string, () => Response][] = [
      ['500', () => new Response('{}', { status: 500 })],
      ['zero', () => json({ total: 0, newThisWeek: 0, updatedThisWeek: 0, hotTopics: [] })],
      ['counted', () => json({ total: 3, newThisWeek: 1, updatedThisWeek: 0, hotTopics: [] })],
    ]
    const seen: string[][] = []
    for (const [name, answer] of cases) {
      stats = answer
      const { headings, text } = await render()
      assert.ok(headings.includes('最新答案'), `${name}: the answers block is on the page: ${JSON.stringify(headings)}`)
      assert.equal(headings.includes('值得再读') || headings.includes('最新原始讨论'), false, `${name}: no old home block`)
      assert.equal(text.includes('公开记录'), false, `${name}: no old stats row`)
      // PR #1472 (break-ui): a count of 0 is left out and a total of 0 drops the row, replacing「zeros included」.
      assert.equal(text.includes('本周新增'), name === 'counted', `${name}: 本周新增 shows only when it is above 0`)
      assert.equal(text.includes('本周更新'), false, `${name}: 本周更新 is 0 in every case and is left out`)
      assert.ok(text.includes('第一批答案还在整理'), `${name}: no answers yet, and the answers block says so`)
      seen.push(headings)
    }
    assert.deepEqual(seen[0], seen[1], 'a failed entry-stats and an empty one lay out the same')
  } finally { await vite.close() }
})
