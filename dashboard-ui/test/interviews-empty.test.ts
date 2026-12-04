/** #1335: /interviews with nothing published shows no search box or filters, only the empty state and a submission example; the controls return once there is a submission. */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'

const win = new Window({ url: 'https://site.example/interviews' })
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

let total = 0
let gate: Promise<void> | null = null
const item = { id: 'iv1', title: '后端二面', company: '某某科技', role: '后端开发', round: '二面', date: '2026-10-20', questions: ['如何设计限流器'], reverseQuestions: [], experience: [] }
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}
g.fetch = async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://site.example')
  if (url.pathname === '/api/auth/me') return json({ loggedIn: false })
  if (url.pathname === '/api/public/interviews') {
    if (gate && url.searchParams.get('view') !== 'recurring') await gate
    if (url.searchParams.get('view') === 'recurring') return json({ items: [] })
    return json(total ? { items: [item], total, companies: ['某某科技'], roles: ['后端开发'], rounds: ['二面'] } : { items: [], total: 0, companies: [], roles: [], rounds: [] })
  }
  return json({ items: [], total: 0 })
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
const mod = await vite.ssrLoadModule('/src/public/InterviewsPage.tsx') as Record<string, never>
const agentMod = await vite.ssrLoadModule('/src/public/use-agent.ts') as { AgentCtx: never }
const cacheMod = await vite.ssrLoadModule('/src/resource-state.ts') as { forgetPublic: () => void }
const InterviewsPage = mod.InterviewsPage as (props: never) => unknown

const settle = async () => { for (let i = 0; i < 30; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
async function mount(href: string, agent: unknown = null) {
  history.replaceState(null, '', href)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const page = createElement(InterviewsPage as never, { id: '' } as never)
  await act(async () => { root.render(createElement((agentMod.AgentCtx as unknown as { Provider: never }).Provider, { value: agent } as never, page)) })
  await settle()
  return async () => { await act(async () => { root.unmount() }); host.remove() }
}
const controls = () => ({ search: document.querySelectorAll('form[role="search"], #iv-q').length, selects: document.body.textContent?.match(/全部公司|全部岗位|全部轮次/g)?.length ?? 0 })

test('noInterviewsYet: only an unfiltered list with total 0', () => {
  assert.equal(mod.noInterviewsYet(undefined as never, false as never), false)
  assert.equal((mod.noInterviewsYet as (d: unknown, f: boolean) => boolean)({ total: 0 }, false), true)
  assert.equal((mod.noInterviewsYet as (d: unknown, f: boolean) => boolean)({ total: 0 }, true), false, 'a filtered empty result keeps the controls')
  assert.equal((mod.noInterviewsYet as (d: unknown, f: boolean) => boolean)({ total: 2 }, false), false)
})

test('no submissions: no search box, no filters; empty state, example and the 问夹夹 entry', async () => {
  total = 0
  const asked: string[] = []
  const unmount = await mount('/interviews', { available: true, isAdmin: false, ask: (prompt: string) => { asked.push(prompt) } })
  try {
    const text = document.body.textContent ?? ''
    assert.deepEqual(controls(), { search: 0, selects: 0 })
    assert.match(text, /还没有公开的面经/)
    assert.match(text, /投稿公开面经：/)
    assert.match(text, /未知的信息不补写/)
    assert.equal(document.querySelector('[data-empty="interviews"] a[href="/topics/career-learning"]')?.textContent, '求职与学习')
    for (const field of ['公司：', '岗位：', '轮次：', '题目：']) assert.ok(text.includes(field), field)
    const button = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('问夹夹怎么投稿'))
    assert.ok(button, 'entry to 问夹夹')
    await act(async () => { button.dispatchEvent(new (globalThis as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent('click', { bubbles: true })) })
    assert.equal(asked.length, 1)
    assert.match(asked[0], /投稿/)
  } finally { await unmount() }
})

test('no submissions and 问夹夹 off: the example stays, the button is not offered', async () => {
  total = 0
  const unmount = await mount('/interviews', null)
  try {
    assert.match(document.body.textContent ?? '', /投稿公开面经：/)
    assert.equal([...document.querySelectorAll('button')].some(b => b.textContent?.includes('问夹夹怎么投稿')), false)
  } finally { await unmount() }
})

test('with submissions the search box and the three filters are back', async () => {
  total = 1
  const unmount = await mount('/interviews')
  try {
    const text = document.body.textContent ?? ''
    assert.equal(controls().search > 0, true)
    assert.equal(controls().selects, 3)
    assert.match(text, /后端二面/)
    assert.equal(text.includes('投稿公开面经：\n'), false)
    assert.equal(document.querySelector('[data-empty="interviews"]'), null)
  } finally { await unmount() }
})

test('a search with no match keeps the controls (not the empty-site state)', async () => {
  total = 0
  const unmount = await mount('/interviews?q=合成词')
  try {
    assert.equal(controls().search > 0, true)
    assert.match(document.body.textContent ?? '', /没有匹配的面经/)
    assert.equal(document.querySelector('[data-empty="interviews"]'), null)
  } finally { await unmount() }
})

test('slow API: loading shows a skeleton, no controls; then the empty state without a second submit hint (#1424)', async () => {
  total = 0
  cacheMod.forgetPublic() // a revisit shows the cached list at once; this is a first visit
  let release!: () => void
  gate = new Promise<void>(resolve => { release = resolve })
  const unmount = await mount('/interviews')
  try {
    assert.deepEqual(controls(), { search: 0, selects: 0 }, 'no controls while loading')
    assert.ok(document.querySelector('[data-loading="interviews"] [aria-label="加载中"]'), 'skeleton')
    assert.equal(document.querySelector('[data-empty="interviews"]'), null)
    release(); gate = null
    await settle()
    assert.deepEqual(controls(), { search: 0, selects: 0 })
    assert.ok(document.querySelector('[data-empty="interviews"]'))
    assert.equal(document.querySelector('[data-loading="interviews"]'), null)
    const text = document.body.textContent ?? ''
    assert.equal(text.includes('怎么投稿'), false, 'no second "how to submit" block')
    assert.equal((text.match(/想投稿？/g) ?? []).length, 1, 'one submit hint (page header)')
    assert.match(text, /投稿公开面经：/)
  } finally { gate = null; await unmount() }
})

test('slow API with submissions: controls appear only after the data', async () => {
  total = 1
  cacheMod.forgetPublic() // a revisit shows the cached list at once; this is a first visit
  let release!: () => void
  gate = new Promise<void>(resolve => { release = resolve })
  const unmount = await mount('/interviews')
  try {
    assert.deepEqual(controls(), { search: 0, selects: 0 })
    release(); gate = null
    await settle()
    assert.equal(controls().search > 0, true)
    assert.equal(controls().selects, 3)
  } finally { gate = null; await unmount() }
})

test.after(async () => { await vite.close() })
