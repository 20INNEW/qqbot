/** content_feedback「解决你的问题了吗」(#733): one report per browser and content, whitelisted fields only. */
import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'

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
  matches: query.includes('min-width: 1024px'), media: query, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false },
})
g.matchMedia = media
win.matchMedia = media as typeof win.matchMedia

type Ev = { name: string; data: Record<string, unknown> }
const seen: Ev[] = []
g.umami = { track(name: string, data?: Record<string, unknown>) { seen.push({ name, data: data ?? {} }) } }
g.fetch = () => { throw new Error('content feedback must not fetch') }

const EMAIL = 'reader@example.org'
const QQ = '10001'

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { ContentFeedback } = await vite.ssrLoadModule('/src/public/ContentFeedback.tsx') as {
  ContentFeedback: (props: { type: '条目' | '问答'; id: string; title?: string; isAdmin?: boolean }) => unknown
}
const analytics = await vite.ssrLoadModule('/src/public/analytics.ts') as typeof import('../src/public/analytics.ts')
after(async () => { await vite.close() })

const feedback = () => seen.filter(event => event.name === 'content_feedback')
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } } }
function byText(root: ParentNode, text: string) {
  const el = [...root.querySelectorAll('button')].find(node => node.textContent === text)
  assert.ok(el, text)
  return el as HTMLButtonElement
}
async function click(el: HTMLButtonElement) { await act(async () => { el.click() }) }
async function mount(props: { type: '条目' | '问答'; id: string; title?: string; isAdmin?: boolean }) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(ContentFeedback, props)) })
  return { host, async unmount() { await act(async () => { root.unmount() }); host.remove() } }
}
function assertWhitelisted(event: Ev) {
  const keys = Object.keys(event.data).filter(k => k !== 'title').sort()
  assert.deepEqual(keys, event.data.vote === 'not_useful' ? ['id', 'is_admin', 'reason', 'type', 'vote'] : ['id', 'is_admin', 'type', 'vote'])
  assert.ok(['条目', '问答'].includes(event.data.type as string))
  assert.equal(typeof event.data.is_admin, 'boolean')
  assert.doesNotMatch(JSON.stringify(event), /@|reader|10001|example\.org/i)
}

describe('content feedback event', () => {
  test('only the fixed votes, reasons and types are reported', () => {
    const ok = analytics.contentFeedbackEvent('条目', 'e1', { vote: 'useful' }, { title: '合成标题' }, true)
    assert.deepEqual(ok, { name: 'content_feedback', data: { type: '条目', id: 'e1', vote: 'useful', title: '合成标题', is_admin: true } })
    const no = analytics.contentFeedbackEvent('问答', 'q1', { vote: 'not_useful', reason: 'outdated' }, null, 'yes')
    assert.deepEqual(no, { name: 'content_feedback', data: { type: '问答', id: 'q1', vote: 'not_useful', reason: 'outdated', is_admin: false } })
    assert.equal(analytics.contentFeedbackEvent('条目', 'e1', { vote: 'not_useful' }), null, '没用 needs a reason')
    assert.equal(analytics.contentFeedbackEvent('条目', 'e1', { vote: 'not_useful', reason: '过时' }), null, 'no free text, and not the Chinese label')
    assert.equal(analytics.contentFeedbackEvent('周报', 'w1', { vote: 'useful' }), null)
    assert.equal(analytics.contentFeedbackEvent('条目', ' ', { vote: 'useful' }), null)
    assert.equal(analytics.contentFeedbackEvent('条目', 'e1', { vote: '有用' }), null)
    const reasonOnLike = analytics.contentFeedbackEvent('条目', 'e1', { vote: 'useful', reason: 'outdated' })
    assert.equal(reasonOnLike && 'reason' in reasonOnLike.data, false)
  })

  test('a title with an email or a QQ-like number is left off', () => {
    assert.equal('title' in analytics.contentFeedbackEvent('问答', 'q1', { vote: 'useful' }, { title: `问 ${EMAIL}` })!.data, false)
    assert.equal('title' in analytics.contentFeedbackEvent('问答', 'q1', { vote: 'useful' }, { title: `加我 ${QQ}` })!.data, false)
    assert.equal([...analytics.contentFeedbackEvent('问答', 'q1', { vote: 'useful' }, { title: '长'.repeat(600) })!.data.title as string].length, 500)
  })

  test('the same content is reported once per store; other content still reports', () => {
    const store = memory()
    assert.ok(analytics.takeContentFeedback('条目', 'e1', { vote: 'useful' }, null, false, store))
    assert.equal(analytics.takeContentFeedback('条目', 'e1', { vote: 'useful' }, null, false, store), null)
    assert.equal(analytics.takeContentFeedback('条目', 'e1', { vote: 'not_useful', reason: 'other' }, null, false, store), null, 'changing the vote does not report again')
    assert.deepEqual(analytics.sentContentFeedback('条目', 'e1', store), { vote: 'useful' })
    assert.ok(analytics.takeContentFeedback('问答', 'e1', { vote: 'not_useful', reason: 'outdated' }, null, false, store), 'same id, other type')
    assert.ok(analytics.takeContentFeedback('条目', 'e2', { vote: 'useful' }, null, false, store))
    assert.equal(analytics.takeContentFeedback('条目', 'e3', { vote: 'not_useful' } as never, null, false, store), null)
    assert.equal(analytics.sentContentFeedback('条目', 'e3', store), null, 'an invalid choice is not remembered')
    assert.doesNotMatch(store.getItem('qqbot.contentFeedback.v1') ?? '', /@|is_admin|title/)
  })

  test('blocked storage still reports once on this page load', () => {
    const blocked = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
    assert.ok(analytics.takeContentFeedback('条目', 'blocked-1', { vote: 'useful' }, null, false, blocked))
    assert.equal(analytics.takeContentFeedback('条目', 'blocked-1', { vote: 'useful' }, null, false, blocked), null)
  })
})

describe('content feedback block', { concurrency: 1 }, () => {
  test('有用 reports once and repeated clicks or a remount do not report again', async () => {
    seen.length = 0
    localStorage.clear()
    const page = await mount({ type: '条目', id: 'entry-1', title: '合成条目' })
    assert.match(page.host.textContent ?? '', /解决你的问题了吗/)
    await click(byText(page.host, '有用'))
    assert.equal(feedback().length, 1)
    assert.deepEqual(feedback()[0].data, { type: '条目', id: 'entry-1', vote: 'useful', title: '合成条目', is_admin: false })
    assert.match(page.host.textContent ?? '', /谢谢反馈/)
    assert.equal(page.host.querySelectorAll('button').length, 0, 'after sending there is nothing left to click')
    await page.unmount()

    const again = await mount({ type: '条目', id: 'entry-1', title: '合成条目' })
    assert.match(again.host.textContent ?? '', /谢谢反馈/, 'the same browser sees its earlier answer')
    assert.equal(again.host.querySelectorAll('button').length, 0)
    await again.unmount()
    assert.equal(feedback().length, 1)
    feedback().forEach(assertWhitelisted)
  })

  test('没用 waits for a reason, and toggling it off reports nothing', async () => {
    seen.length = 0
    localStorage.clear()
    const page = await mount({ type: '问答', id: 'qa-1', title: `合成问题 ${EMAIL}`, isAdmin: true })
    await click(byText(page.host, '没用'))
    assert.ok(page.host.querySelector('[aria-label="哪里没用"]'))
    assert.equal(feedback().length, 0)
    await click(byText(page.host, '没用'))
    assert.equal(page.host.querySelector('[aria-label="哪里没用"]'), null)
    assert.equal(feedback().length, 0)
    await click(byText(page.host, '没用'))
    await click(byText(page.host, '没答到点上'))
    assert.equal(feedback().length, 1)
    assert.deepEqual(feedback()[0].data, { type: '问答', id: 'qa-1', vote: 'not_useful', reason: 'off_target', is_admin: true })
    assert.match(page.host.textContent ?? '', /没答到点上/)
    await page.unmount()
    feedback().forEach(assertWhitelisted)
  })

  test('switching to another content shows the question again', async () => {
    seen.length = 0
    localStorage.clear()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => { root.render(createElement(ContentFeedback, { type: '条目', id: 'a' })) })
    await click(byText(host, '有用'))
    await act(async () => { root.render(createElement(ContentFeedback, { type: '条目', id: 'b' })) })
    assert.match(host.textContent ?? '', /解决你的问题了吗/)
    await click(byText(host, '有用'))
    assert.deepEqual(feedback().map(e => e.data.id), ['a', 'b'])
    await act(async () => { root.unmount() })
    host.remove()
  })
})
