/** #823: the workspace leads with 上次来之后 and 我的问答. Attribution and level settings live on
 * /account; the workspace keeps one summary line linking there, and an email account without a
 * level sees no level card anywhere. #899: the identity or bind banner comes after the personal
 * content, and the page has no site-wide Q&A or bottom 问夹夹 card. */
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'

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

const LEVEL = { rank: 3, name: '填坑人', months: 7, score: 52, next: { rank: 4, name: '引路人', need: 48 }, perks: [], items: [{ label: '回答被整理进答案', count: 4, points: 40 }] }
let tier: 'member' | 'email' = 'member'
g.fetch = (async (url: string, init?: RequestInit) => {
  const target = String(url)
  if (init?.method === 'POST') return Response.json({ ok: true })
  if (target.includes('/api/auth/me')) return Response.json({ loggedIn: true, tier, email: 'a@example.org', id: '11111111-2222-4333-8444-555555555555', isAdmin: false })
  if (target.includes('/api/auth/qq/history')) return Response.json({ items: [] })
  if (target.includes('/api/auth/qq')) return Response.json(tier === 'member' ? { bound: true, inGroup: true, boundAt: '2026-09-01T00:00:00.000Z' } : { bound: false })
  if (target.includes('/api/workspace/updates')) return Response.json({ since: '2026-10-01T00:00:00.000Z', newEntries: [], updatedEntries: [], latestWeekly: null })
  if (target.includes('/api/workspace/questions')) return Response.json({ items: [], total: 0, page: 1, pageSize: 20, member: tier === 'member' })
  if (target.includes('/api/workspace/attribution')) return Response.json({ canEnable: tier === 'member', attribution: null })
  if (target.includes('/api/workspace/level')) return Response.json({ hidden: false, level: tier === 'member' ? LEVEL : null, levelUp: null })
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
const { WorkspaceProbe } = await vite.ssrLoadModule('/test/onboarding-harness.tsx') as { WorkspaceProbe: (props: { onAsk: (prompt: string) => void }) => unknown }
const { AccountPage } = await vite.ssrLoadModule('/src/public/AccountPage.tsx') as { AccountPage: () => unknown }
const { accountChanged } = await vite.ssrLoadModule('/src/public/use-account.ts') as { accountChanged: () => void }

async function flush() {
  for (let i = 0; i < 40; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}
const mounted: (() => Promise<void>)[] = []
async function mount(node: unknown) {
  accountChanged()
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(node as Parameters<typeof root.render>[0]) })
  await flush()
  let done = false
  const unmount = async () => { if (done) return; done = true; await act(async () => { root.unmount() }); host.remove() }
  mounted.push(unmount)
  return { host, unmount }
}
const headingWith = (host: HTMLElement, text: string) => [...host.querySelectorAll('h1, h2, h3, span, a')].find(el => el.textContent?.trim() === text)
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

after(async () => {
  for (const unmount of mounted) await unmount()
  await vite.close()
  await win.happyDOM.abort()
})

describe('workspace order (#823)', { concurrency: 1 }, () => {
  test('a member: 上次来之后 and 我的问答 come first, then one summary line that links to /account', async () => {
    tier = 'member'
    localStorage.clear()
    const { host, unmount } = await mount(createElement(WorkspaceProbe, { onAsk() {} }))
    const since = headingWith(host, '上次来之后'), mine = headingWith(host, '我的问答'), identity = headingWith(host, '你是群友身份')
    const summary = host.querySelector('[aria-label="署名和等级"]')
    assert.ok(since && mine, 'both sections render')
    assert.ok(identity, 'a member sees the identity banner')
    assert.ok(summary, 'the summary line renders')
    assert.ok(before(since, mine) && before(mine, identity) && before(identity, summary), 'the order is 上次来之后, 我的问答, identity, summary')
    assert.equal(host.textContent?.includes('最新原始讨论'), false, 'no site-wide Q&A on the workspace')
    assert.equal(host.textContent?.includes('有问题就问夹夹'), false, 'no bottom 问夹夹 card')
    assert.match(summary.textContent ?? '', /署名：未开启/)
    assert.match(summary.textContent ?? '', /第 3 级「填坑人」/)
    assert.equal(summary.querySelector('a')?.getAttribute('href'), '/account#contributor')
    assert.equal(host.querySelector('input[placeholder^="2–20 个字"]'), null, 'no attribution form on the workspace')
    assert.equal(host.textContent?.includes('回答被整理进答案'), false, 'no level breakdown on the workspace')
    await unmount()
  })

  test('an email account without a level: no summary line and no level card', async () => {
    tier = 'email'
    localStorage.clear()
    const home = await mount(createElement(WorkspaceProbe, { onAsk() {} }))
    assert.equal(home.host.querySelector('[aria-label="署名和等级"]'), null)
    const mine = headingWith(home.host, '我的问答'), bind = headingWith(home.host, '绑定 QQ，多三件事')
    assert.ok(mine && bind, 'an older email account sees 我的问答 and then the bind banner')
    assert.ok(before(mine, bind), 'the bind banner comes after 我的问答')
    assert.match(home.host.querySelector('h1 + p')?.textContent ?? '', /邮箱账号$/)
    // The bind perks name 贡献者等级 (#897); the card itself is told apart by its rule line.
    assert.equal(home.host.textContent?.includes('等级只升不降'), false, 'no level card on the workspace')
    await home.unmount()
    const account = await mount(createElement(AccountPage))
    assert.equal(account.host.textContent?.includes('等级只升不降'), false, '/account has no empty level card')
    assert.equal(account.host.querySelector('input[placeholder^="2–20 个字"]'), null)
    await account.unmount()
  })

  test('/account holds the attribution form and the level breakdown for a member', async () => {
    tier = 'member'
    const { host, unmount } = await mount(createElement(AccountPage))
    const section = host.querySelector('#contributor')
    assert.ok(section, '/account#contributor exists')
    assert.ok(section.querySelector('input[placeholder^="2–20 个字"]'), 'attribution form')
    assert.ok(section.textContent?.includes('回答被整理进答案'), 'level breakdown')
    await unmount()
  })
})
