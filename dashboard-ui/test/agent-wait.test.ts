/** 问夹夹 shows thinking progress, then the answer, and a timeout is not “已停止” (#576). */
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'

const win = new Window({ url: 'https://site.example/' })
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
const g = globalThis as typeof globalThis & { matchMedia: typeof media }
g.matchMedia = media
win.matchMedia = media as typeof win.matchMedia
g.fetch = () => { throw new Error('the waiting panel must not fetch') }

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { AgentPanel } = await vite.ssrLoadModule('/src/public/AgentPanel.tsx') as {
  AgentPanel: (props: { agent: Record<string, unknown>; signedIn: boolean; loginHref: string }) => unknown
}

const base = {
  available: true, status: 'on', shown: true, isAdmin: false, busy: true, notice: null, focusKey: 0, draft: '',
  attached: null, threadId: 'thread-1', title: '合成',
  quota: { tier: 'account', limit: 20, remaining: 19 },
  setOpen() {}, setDraft() {}, send() {}, stop() {}, retry() {}, reset() {}, detach() {},
}
const question = { id: 'q1', role: 'user', text: '示例：什么时候该把一个 agent 拆成多个？', state: 'done' }

async function show(thread: Record<string, unknown>[]) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(AgentPanel, { agent: { ...base, thread }, signedIn: true, loginHref: '/login' })) })
  const text = host.textContent ?? ''
  await act(async () => { root.unmount() })
  host.remove()
  return text
}

after(async () => { await vite.close(); await win.happyDOM.abort() })

describe('问夹夹 waiting states', { concurrency: 1 }, () => {
  test('thinking, lookup, answer text and timeout replace one another', async () => {
    const startedAt = Date.now() - 12_000
    const thinking = await show([question, { id: 'a1', role: 'agent', text: '', state: 'streaming', phase: 'thinking', startedAt }])
    assert.match(thinking, /夹夹正在思考… 1[23] 秒/)
    assert.doesNotMatch(thinking, /输出中|正在查资料|SECRET/)

    const search = await show([question, { id: 'a1', role: 'agent', text: '', state: 'streaming', phase: 'search', startedAt }])
    assert.match(search, /正在查资料/)
    assert.doesNotMatch(search, /夹夹正在思考|输出中/)

    const writing = await show([question, { id: 'a1', role: 'agent', text: '示例回答：先别拆。', state: 'streaming', phase: 'search', startedAt }])
    assert.match(writing, /输出中/)
    assert.match(writing, /示例回答：先别拆。/)
    assert.doesNotMatch(writing, /夹夹正在思考|正在查资料/)

    const timed = await show([question, { id: 'a1', role: 'agent', text: '', state: 'failed', reason: 'timeout' }])
    assert.match(timed, /想太久了，这次没有答完。/)
    assert.match(timed, /没有收到回答。/)
    assert.doesNotMatch(timed, /已停止|夹夹正在思考/)

    const stopped = await show([question, { id: 'a1', role: 'agent', text: '', state: 'stopped' }])
    assert.match(stopped, /已停止/)
    assert.doesNotMatch(stopped, /想太久了/)
  })

  test('a spent quota locks the composer; a rate limit counts down and still allows sending (#1632)', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const composer = { ...base, busy: false, draft: '还想问这个', thread: [], queued: null, readOnly: false, setNotice() {} }
    await act(async () => { root.render(createElement(AgentPanel, { agent: { ...composer, notice: { kind: 'quota', text: '今天的网页夹夹次数已用完，北京时间零点重置。' } }, signedIn: true, loginHref: '/login' })) })
    const send = host.querySelector('button[type="submit"]') as HTMLButtonElement | null
    const box = host.querySelector('#agent-input') as HTMLTextAreaElement | null
    assert.equal(send?.disabled, true)
    assert.equal(box?.disabled, true)
    assert.match(host.textContent ?? '', /北京时间零点重置/)
    await act(async () => { root.render(createElement(AgentPanel, { agent: { ...composer, notice: { kind: 'rate_limited', text: '问得太快了，60 秒后再问。', retryAfter: 60 } }, signedIn: true, loginHref: '/login' })) })
    const again = host.querySelector('button[type="submit"]') as HTMLButtonElement | null
    const input = host.querySelector('#agent-input') as HTMLTextAreaElement | null
    assert.equal(again?.disabled, false)
    assert.equal(input?.disabled, false)
    assert.match(host.textContent ?? '', /60 秒后再问/)
    assert.doesNotMatch(host.textContent ?? '', /次数已用完|额度用完/)
    await act(async () => { root.unmount() })
    host.remove()
  })
})
