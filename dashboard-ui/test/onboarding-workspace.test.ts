/** Renders the signed-in home and checks the first-visit checklist (#479). */
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { BIND_NOTE, BIND_PERKS } from '../src/public/bind-perks.ts'

const win = new Window({ url: 'https://site.example/home' })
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

const ID = '11111111-2222-4333-8444-555555555555'
const EMAIL = 'a@example.org'
type Ev = { name: string; data: Record<string, unknown> }
const seen: Ev[] = []
let seenPosts = 0
let isAdmin = false
let enrolled = false
let qqBound = false
g.umami = { track(name: string, data?: Record<string, unknown>) { seen.push({ name, data: data ?? {} }) } }
g.fetch = (async (url: string, init?: RequestInit) => {
  const target = String(url)
  if (init?.method === 'POST' && target.includes('/api/workspace/seen')) { seenPosts += 1; return Response.json({ ok: true }) }
  if (target.includes('/api/auth/me')) return Response.json({ loggedIn: true, tier: 'email', email: EMAIL, id: ID, isAdmin })
  if (target.includes('/api/auth/qq')) return Response.json(qqBound ? { bound: true, inGroup: true, boundAt: '2026-10-01T00:00:00.000Z' } : { bound: false })
  if (target.includes('/api/workspace/updates')) return Response.json({ since: '2026-10-01T00:00:00.000Z', newEntries: [], updatedEntries: [], latestWeekly: null })
  if (target.includes('/api/public/conversations')) return Response.json({ items: [], total: 0, page: 1, pageSize: 6 })
  return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const onboarding = await vite.ssrLoadModule('/src/public/onboarding.ts') as { noteNewAccount: (created: unknown) => void }
const { WorkspaceProbe } = await vite.ssrLoadModule('/test/onboarding-harness.tsx') as { WorkspaceProbe: (props: { onAsk: (prompt: string) => void }) => unknown }

const asked: string[] = []
async function flush() {
  for (let i = 0; i < 40; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}
async function mount(): Promise<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> {
  if (enrolled) onboarding.noteNewAccount(true)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(WorkspaceProbe, { onAsk: (prompt: string) => asked.push(prompt) })) })
  await flush()
  return { root, host }
}
async function click(selector: string) {
  const el = document.querySelector(selector) as HTMLElement | null
  assert.ok(el, selector)
  await act(async () => { el.click() })
  await flush()
}
const steps = () => seen.filter(event => event.name === 'onboarding_step')
const heading = () => document.querySelector('h1')?.textContent
const bindBanner = () => [...document.querySelectorAll('button')].some(button => button.textContent?.includes('稍后再说'))

after(async () => {
  await vite.close()
  await win.happyDOM.abort()
})

describe('workspace first visit', { concurrency: 1 }, () => {
  test('a new account sees 欢迎, the checklist, and one view per step; an older account does not', async () => {
    seen.length = 0
    seenPosts = 0
    asked.length = 0
    isAdmin = true
    enrolled = true
    qqBound = false
    localStorage.clear()
    const { root } = await mount()
    assert.equal(heading(), '欢迎')
    assert.equal(document.body.textContent?.includes('上次来之后'), false)
    assert.equal(document.body.textContent?.includes('夹夹会翻已经整理好的答案和群里的公开讨论，带着出处回答你。'), true)
    const card = document.querySelector('[aria-label="新手引导"]')
    const title = document.querySelector('h1')
    assert.ok(card && title)
    assert.ok(card.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING, 'the checklist is above the title')
    // Step 1 is text (#899): nothing to click. Binding is offered once: step 3, not the banner too.
    assert.equal(card.querySelector('[data-step="welcome"] button, [data-step="welcome"] a'), null)
    assert.equal(bindBanner(), false, 'no bind banner while the checklist is up')
    assert.equal(document.body.textContent?.includes(BIND_NOTE), false)
    assert.equal(document.body.textContent?.includes('最新原始讨论'), false)
    assert.equal(document.body.textContent?.includes('有问题就问夹夹'), false)
    assert.equal(document.querySelector('h1 + p')?.textContent, `${EMAIL} · 邮箱账号`, 'the welcome line is the email and the account kind')
    assert.deepEqual(steps().map(event => event.data), [
      { step: 1, step_name: 'welcome', action: 'view', is_admin: true },
      { step: 2, step_name: 'first_question', action: 'view', is_admin: true },
      { step: 3, step_name: 'bind_qq', action: 'view', is_admin: true },
    ])
    assert.equal(seenPosts, 0, 'updates stay unseen while the checklist is up')
    for (const event of seen) {
      const blob = JSON.stringify(event)
      assert.equal(blob.includes(EMAIL), false)
      assert.equal(blob.includes(ID), false)
    }
    await click('[data-step="first_question"] button:last-child')
    assert.deepEqual(asked, [''])
    assert.equal(steps().filter(event => event.data.step_name === 'first_question' && event.data.action === 'complete').length, 1)
    await click('[aria-label="跳过绑定 QQ"]')
    assert.equal(seen.filter(event => event.name === 'onboarding_done').length, 0)
    assert.equal(steps().at(-1)?.data.action, 'skip')
    assert.equal(steps().at(-1)?.data.step_name, 'bind_qq')
    assert.equal(steps().filter(event => event.data.step_name === 'welcome').map(event => event.data.action).join(), 'view', 'step 1 only reports view')
    assert.equal(document.querySelector('[aria-label="新手引导"]'), null)
    assert.equal(heading(), '欢迎回来')
    assert.equal(document.body.textContent?.includes('上次来之后'), true)
    assert.equal(bindBanner(), false, 'skipping step 3 also keeps the banner away')
    assert.equal(seenPosts, 1)
    await act(async () => { root.unmount() })
    seen.length = 0
    const again = await mount()
    await flush()
    assert.equal(heading(), '欢迎回来')
    assert.equal(document.querySelector('[aria-label="新手引导"]'), null)
    assert.deepEqual(seen.map(event => event.name).filter(name => name.startsWith('onboarding')), [])
    await act(async () => { again.root.unmount() })
  })

  test('closing the card skips every remaining step; 稍后再说 hides the bind banner', async () => {
    seen.length = 0
    seenPosts = 0
    asked.length = 0
    isAdmin = false
    enrolled = true
    qqBound = false
    localStorage.clear()
    const first = await mount()
    assert.equal(heading(), '欢迎')
    assert.equal(bindBanner(), false)
    await click('[aria-label="关闭引导"]')
    assert.deepEqual(steps().filter(event => event.data.action === 'skip').map(event => event.data.step_name), ['first_question', 'bind_qq'])
    assert.equal(seen.filter(event => event.name === 'onboarding_done').length, 0)
    assert.equal(steps().every(event => event.data.is_admin === false), true)
    assert.equal(heading(), '欢迎回来')
    assert.equal(document.body.textContent?.includes(BIND_NOTE), false, 'closing also puts the bind banner away')
    assert.equal(bindBanner(), false)
    await act(async () => { first.root.unmount() })

    seen.length = 0
    enrolled = false
    localStorage.clear()
    const older = await mount()
    assert.equal(heading(), '欢迎回来')
    assert.equal(document.querySelector('[aria-label="新手引导"]'), null)
    assert.equal(document.body.textContent?.includes('上次来之后'), true)
    assert.equal(steps().length, 0)
    // The banner lists the same three perks as every other page (#897) and the note.
    for (const [title] of BIND_PERKS) assert.equal(document.body.textContent?.includes(title), true, `the bind banner says ${title}`)
    assert.equal(document.body.textContent?.includes(BIND_NOTE), true)
    assert.equal(bindBanner(), true, 'an older email account sees the banner once the checklist is not there')
    const later = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('稍后再说'))
    assert.ok(later)
    await act(async () => { later.click() })
    await flush()
    assert.equal(document.body.textContent?.includes(BIND_NOTE), false)
    assert.equal(seen.filter(event => event.name.startsWith('onboarding')).length, 0)
    await act(async () => { older.root.unmount() })
  })

  test('onboarding_done fires once when a bound new account asks its first question; step 1 needs nothing', async () => {
    seen.length = 0
    seenPosts = 0
    asked.length = 0
    isAdmin = false
    enrolled = true
    qqBound = true
    localStorage.clear()
    const { root } = await mount()
    assert.equal(heading(), '欢迎')
    assert.equal(bindBanner(), false)
    assert.deepEqual(steps().map(event => `${event.data.step_name}:${event.data.action}`), ['welcome:view', 'first_question:view', 'bind_qq:view', 'bind_qq:complete'])
    assert.equal(seen.filter(event => event.name === 'onboarding_done').length, 0)
    assert.equal(document.querySelector('[data-step="bind_qq"]')?.textContent?.includes('已完成'), true)
    await click('[data-step="first_question"] button:last-child')
    assert.deepEqual(asked, [''])
    assert.deepEqual(seen.filter(event => event.name === 'onboarding_done').map(event => event.data), [{ is_admin: false }])
    assert.equal(steps().some(event => event.data.step_name === 'welcome' && event.data.action !== 'view'), false)
    assert.equal(document.querySelector('[aria-label="新手引导"]'), null)
    assert.equal(heading(), '欢迎回来')
    await act(async () => { root.unmount() })
    seen.length = 0
    const again = await mount()
    assert.equal(seen.filter(event => event.name.startsWith('onboarding')).length, 0, 'done is reported once')
    await act(async () => { again.root.unmount() })
    qqBound = false
  })
})
