/** feedback_impression and the 不满提示 (#1464): the buttons stay visible, are counted once when seen, and a complaint hints once per conversation. */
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

class FakeObserver {
  static all: FakeObserver[] = []
  cb: (entries: Array<{ isIntersecting: boolean }>) => void
  constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) { this.cb = cb; FakeObserver.all.push(this) }
  observe() {}
  disconnect() { this.cb = () => {} }
  show(on: boolean) { this.cb([{ isIntersecting: on }]) }
}
g.IntersectionObserver = FakeObserver
g.fetch = () => Promise.resolve(new Response('{}', { status: 404 }))

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { AgentPanel } = await vite.ssrLoadModule('/src/public/AgentPanel.tsx') as { AgentPanel: (props: { agent: Record<string, unknown>; signedIn: boolean; loginHref: string }) => unknown }
const { ContentFeedback } = await vite.ssrLoadModule('/src/public/ContentFeedback.tsx') as { ContentFeedback: (props: Record<string, unknown>) => unknown }
const { feedbackImpressionEvent, takeFeedbackImpression } = await vite.ssrLoadModule('/src/public/analytics.ts') as typeof import('../src/public/analytics.ts')
const { isDissatisfied, nudgeTarget } = await vite.ssrLoadModule('/src/public/answer-feedback.ts') as typeof import('../src/public/answer-feedback.ts')

const T1 = '11111111-2222-4333-8444-555555555551'
const T2 = '11111111-2222-4333-8444-555555555552'
const impressions = () => seen.filter(e => e.name === 'feedback_impression')

describe('feedback_impression event', () => {
  test('agent and answer_page carry their own ids and nothing else', () => {
    assert.deepEqual(feedbackImpressionEvent({ surface: 'agent', threadId: 't-1', turnId: T1 }, true), { name: 'feedback_impression', data: { surface: 'agent', thread_id: 't-1', message_id: T1, is_admin: true } })
    assert.deepEqual(feedbackImpressionEvent({ surface: 'answer_page', type: '问答', id: ' a1 ' }), { name: 'feedback_impression', data: { surface: 'answer_page', type: '问答', id: 'a1', is_admin: false } })
  })
  test('an answer without an id, or an unknown content type, is not counted', () => {
    assert.equal(feedbackImpressionEvent({ surface: 'agent' }), null)
    assert.equal(feedbackImpressionEvent({ surface: 'answer_page', type: '周报', id: 'x' }), null)
    assert.equal(feedbackImpressionEvent({ surface: 'answer_page', type: '问答', id: '  ' }), null)
  })
  test('the same answer is counted once per page load', () => {
    const seenKeys = new Set<string>()
    assert.ok(takeFeedbackImpression({ surface: 'agent', messageId: 'm1' }, false, seenKeys))
    assert.equal(takeFeedbackImpression({ surface: 'agent', messageId: 'm1' }, false, seenKeys), null)
    assert.ok(takeFeedbackImpression({ surface: 'agent', messageId: 'm2' }, false, seenKeys))
    assert.ok(takeFeedbackImpression({ surface: 'answer_page', type: '问答', id: 'm1' }, false, seenKeys), 'another surface is its own count')
  })
})

describe('不满提示 rules', () => {
  test('complaints are recognised, ordinary follow-ups are not', () => {
    for (const text of ['为什么你的介绍总是戛然而止', '不对', '你没回答我的问题', '答非所问']) assert.equal(isDissatisfied(text), true, text)
    for (const text of ['再详细讲讲', '谢谢', '']) assert.equal(isDissatisfied(text), false, text)
  })
  test('ordinary follow-ups with 「为什么」 or 「没用」 are not complaints (#1489)', () => {
    for (const text of ['为什么叫 Claude Code？', '为什么你们叫夹夹？', '为什么你叫夹夹', '为什么要用 pnpm', '你没用 Docker 吗', '你们没用 Docker 吗？', '没用 Docker 能跑吗', '我没用过它，怎么装？', '我没用到这个功能', '没用上代理要紧吗']) assert.equal(isDissatisfied(text), false, text)
    assert.equal(nudgeTarget([{ id: 'u', role: 'user', state: 'done' }, { id: 'a1', role: 'agent', state: 'done', trackId: T1 }], '为什么你们叫夹夹？'), null)
    assert.equal(nudgeTarget([{ id: 'u', role: 'user', state: 'done' }, { id: 'a1', role: 'agent', state: 'done', trackId: T1 }], '你没用 Docker 吗'), null)
  })
  test('a plain 「没用」 about the answer is a complaint (#1489)', () => {
    for (const text of ['没用', '完全没用', '真的没用！', '没用。', '你说的没用', '你说的没用。', '这个回答没用', '你没用', '你完全没用', '没什么用', '为什么你只讲了一半', '为什么回答这么短']) assert.equal(isDissatisfied(text), true, text)
    assert.equal(nudgeTarget([{ id: 'u', role: 'user', state: 'done' }, { id: 'a1', role: 'agent', state: 'done', trackId: T1 }], '你说的没用'), 'a1')
    assert.equal(nudgeTarget([{ id: 'u', role: 'user', state: 'done' }, { id: 'a1', role: 'agent', state: 'done', trackId: T1 }], '完全没用'), 'a1')
  })
  const done = (id: string, track: string | undefined, extra: object = {}) => ({ id, role: 'agent' as const, state: 'done', trackId: track, ...extra })
  const user = { id: 'u', role: 'user' as const, state: 'done' }
  test('hints under the last saved answer, only for a complaint', () => {
    assert.equal(nudgeTarget([user, done('a1', T1)], '不对'), 'a1')
    assert.equal(nudgeTarget([user, done('a1', T1)], '再讲讲'), null)
  })
  test('once per conversation', () => {
    assert.equal(nudgeTarget([user, done('a1', T1, { nudge: true }), user, done('a2', T2)], '为什么'), null)
  })
  test('no hint under an example, an unsaved answer, a failed answer or when the last message is a question', () => {
    assert.equal(nudgeTarget([user, done('a1', T1, { example: 'x' })], '不对'), null)
    assert.equal(nudgeTarget([user, done('a1', undefined)], '不对'), null)
    assert.equal(nudgeTarget([user, done('a1', T1, { state: 'failed' })], '不对'), null)
    assert.equal(nudgeTarget([done('a1', T1), user], '不对'), null)
    assert.equal(nudgeTarget([], '不对'), null)
  })
})

function agent(thread: unknown[]) {
  return {
    available: true, status: 'on', shown: true, isAdmin: false, busy: false, notice: null, focusKey: 0, draft: '',
    attached: null, threadId: 'thread-1', title: '合成', quota: { tier: 'account', limit: 20, remaining: 19 }, thread,
    setOpen() {}, setDraft() {}, send() {}, stop() {}, retry() {}, reset() {}, detach() {},
  }
}
async function mountPanel(thread: unknown[]) {
  seen.length = 0; FakeObserver.all = []
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(AgentPanel, { agent: agent(thread), signedIn: true, loginHref: '/login' })) })
  return { host, async unmount() { await act(async () => { root.unmount() }); host.remove() } }
}
const q = (id: string) => ({ id, role: 'user', text: '合成问题', state: 'done' })
const a = (id: string, turn: string, extra: object = {}) => ({ id, role: 'agent', text: '合成回答', state: 'done', trackId: turn, threadId: 'thread-1', ...extra })

describe('问夹夹 panel', { concurrency: 1 }, () => {
  test('both answers show their buttons without hover; only the newest is pinned', async () => {
    const page = await mountPanel([q('q1'), a('a1', T1), q('q2'), a('a2', T2)])
    const rows = [...page.host.querySelectorAll('[data-feedback]')]
    assert.deepEqual(rows.map(r => r.getAttribute('data-feedback')), ['answer', 'latest'])
    assert.match(rows[1].className, /sticky/)
    assert.doesNotMatch(rows[0].className, /sticky/)
    for (const b of page.host.querySelectorAll('button[aria-label="有用"], button[aria-label="没用"]')) assert.doesNotMatch(b.className, /(?:^|\s)(?:hidden|opacity-0|invisible)|group-hover/)
    assert.match(page.host.querySelector('button[aria-label="有用"]')!.className, /max-sm:size-11/, 'a touch-sized target on a phone')
    await page.unmount()
  })
  test('an impression is reported when the buttons come into view, once per answer', async () => {
    const page = await mountPanel([q('q1'), a('a1', T1)])
    assert.equal(impressions().length, 0, 'not seen yet')
    await act(async () => { FakeObserver.all[0].show(false) })
    assert.equal(impressions().length, 0)
    await act(async () => { FakeObserver.all[0].show(true) })
    assert.deepEqual(impressions().map(e => e.data), [{ surface: 'agent', thread_id: 'thread-1', message_id: T1, is_admin: false }])
    await page.unmount()
    const again = await mountPanel([q('q1'), a('a1', T1)])
    await act(async () => { FakeObserver.all[0].show(true) })
    assert.equal(impressions().length, 0, 'the same answer is not counted twice in a page load')
    await again.unmount()
  })
  test('the hint shows under the flagged answer, opens the reasons and goes away once voted', async () => {
    const page = await mountPanel([q('q1'), a('a1', T2, { nudge: true }), q('q2'), a('a2', '11111111-2222-4333-8444-5555555555ff')])
    const hints = [...page.host.querySelectorAll('button')].filter(b => b.textContent === '这条没帮上忙？点一下告诉夹夹')
    assert.equal(hints.length, 1)
    await act(async () => { hints[0].click() })
    assert.ok([...page.host.querySelectorAll('button')].some(b => b.textContent === '没回答问题'), 'the reasons open')
    assert.equal([...page.host.querySelectorAll('button')].filter(b => b.textContent === '这条没帮上忙？点一下告诉夹夹').length, 0)
    await page.unmount()
  })
})

for (const width of [1280, 390]) {
  const phone = width < 640
  describe(`${width} 宽：点击区和底部留白 (#1489)`, { concurrency: 1 }, () => {
    const setWidth = () => { win.happyDOM.setViewport({ width, height: 844 }) }
    test('反馈按钮、原因和提示在手机宽度下至少 44px', async () => {
      setWidth()
      const page = await mountPanel([q('q1'), a('a1', T2, { nudge: true })])
      assert.equal(win.innerWidth, width)
      const targets = [...page.host.querySelectorAll('button[aria-label="有用"], button[aria-label="没用"]')]
      const hint = [...page.host.querySelectorAll('button')].find(b => b.textContent === '这条没帮上忙？点一下告诉夹夹')!
      await act(async () => { hint.click() })
      targets.push(hint, ...page.host.querySelectorAll('[role="group"] button'))
      assert.ok(targets.length >= 7)
      for (const b of targets) {
        if (phone) assert.match(b.className, /max-sm:(?:size-11|h-11|min-h-11)/, b.textContent || b.getAttribute('aria-label') || '')
        else assert.doesNotMatch(b.className, /(?:^|\s)(?:size-11|h-11|min-h-11)/)
      }
      await page.unmount()
    })
    test('只有最新回答在气泡底部留出反馈行的空间，旧回答不留（真实排版见 answer-feedback-layout.test.ts）', async () => {
      setWidth()
      const page = await mountPanel([q('q1'), a('a1', T1), q('q2'), a('a2', T2)])
      const bubbles = [...page.host.querySelectorAll<HTMLElement>('.prose-roomy')]
      const rows = [...page.host.querySelectorAll<HTMLElement>('[data-feedback]')]
      assert.equal(bubbles[0].style.paddingBottom, '')
      assert.match(bubbles[1].style.paddingBottom, /^\d+px$/)
      assert.ok(parseInt(bubbles[1].style.paddingBottom) > 12)
      assert.equal(rows[0].style.marginTop, '')
      assert.match(rows[1].style.marginTop, /^-\d+px$/, '行落在留出的空间里，页面不多出空白')
      await page.unmount()
    })
  })
}

describe('answer page 「解决你的问题了吗」', () => {
  test('is counted when it is seen', async () => {
    seen.length = 0; FakeObserver.all = []
    const host = document.createElement('div'); document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => { root.render(createElement(ContentFeedback, { type: '问答', id: 'qa-7', title: '合成' })) })
    assert.ok(host.querySelector('section[aria-label="解决你的问题了吗"]'))
    await act(async () => { FakeObserver.all[0].show(true) })
    assert.deepEqual(impressions().map(e => e.data), [{ surface: 'answer_page', type: '问答', id: 'qa-7', is_admin: false }])
    await act(async () => { root.unmount() }); host.remove()
  })
  for (const width of [1280, 390]) test(`${width} 宽：有用/没用和原因按钮的点击区`, async () => {
    win.happyDOM.setViewport({ width, height: 844 })
    const host = document.createElement('div'); document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => { root.render(createElement(ContentFeedback, { type: '问答', id: `qa-w${width}` })) })
    const buttons = [...host.querySelectorAll('button')]
    await act(async () => { buttons[1].click() })
    const all = [...host.querySelectorAll('button')]
    assert.ok(all.length > 2)
    for (const b of all) {
      if (width < 640) assert.match(b.className, /max-sm:h-11/, b.textContent || '')
      else assert.doesNotMatch(b.className, /(?:^|\s)h-11/)
    }
    await act(async () => { root.unmount() }); host.remove()
  })
})

after(async () => { await vite.close() })
