/** 我的画像 (#1167) on the #1157 owner API: group names, dates, edit and delete with rollback, empty and closed states. */
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { draftProblem, factDates, isProfile, liveCount, locate, scopeViews, summaryNote, withEdit, withFact, withoutFact, type Profile, type ProfileFact } from '../src/public/profile.ts'
import { documentTitle, navLabelFor, parseRoute } from '../src/public/route.ts'
import { isSpaDocument } from '../../gateway/lib/spa-routes.js'

const fact = (id: string, over: Partial<ProfileFact> = {}): ProfileFact => ({
  id, category: 'learning', label: '在学', text: `合成条目 ${id}`, origin: 'model', observedAt: '2026-10-12T20:00:00Z', eventAt: null,
  updatedAt: '2026-10-12T20:00:00Z', expired: false, basis: [{ at: '2026-10-12T20:00:00Z', question: `示例问题 ${id}` }], ...over,
})
const profile = (): Profile => ({ scopes: [
  { kind: 'web', key: 'web', paused: false, facts: [fact('w1')] },
  { kind: 'group', key: 'gb', paused: true, facts: [fact('b1')] },
  { kind: 'group', key: 'ga', paused: false, facts: [fact('a1'), fact('a2', { expired: true })] },
] })

test('route: /home/profile is a workspace page, served by the Worker shell too', () => {
  assert.deepEqual(parseRoute('/home/profile', '?id=x'), { page: 'profile', id: '' })
  assert.equal(navLabelFor('profile'), '工作台')
  assert.equal(documentTitle('profile'), '我的画像 · 夹夹')
  assert.equal(isSpaDocument('/home/profile'), true)
})

test('scopes: one group is 「QQ 群」, several are numbered by key whatever the answer order, the web last', () => {
  assert.deepEqual(scopeViews(profile()).map(s => [s.key, s.title]), [['ga', 'QQ 群 1'], ['gb', 'QQ 群 2'], ['web', '网页']])
  const one: Profile = { scopes: [{ kind: 'group', key: 'gz', paused: false, facts: [fact('z')] }, { kind: 'group', key: 'ga', paused: false, facts: [] }] }
  assert.deepEqual(scopeViews(one).map(s => s.title), ['QQ 群'], 'a scope left empty after a delete is not a group')
  assert.equal(liveCount(profile()), 2, 'expired facts and a paused group are not used')
  assert.equal(summaryNote(profile()), '夹夹记了 4 条关于你的背景，用来调整回答的深浅')
  assert.equal(summaryNote({ scopes: [] }), '夹夹还没记下关于你的背景')
})

test('dates are Beijing days; the event date only when there is one', () => {
  assert.deepEqual(factDates(fact('x')), ['2026-10-13 记下'])
  assert.deepEqual(factDates(fact('x', { eventAt: '2026-10-29' })), ['2026-10-13 记下', '事情在 2026-10-29'])
})

test('the answer shape: anything else is rejected before it reaches the page', () => {
  assert.equal(isProfile(profile()), true)
  for (const bad of [null, {}, { scopes: {} }, { scopes: [{ kind: 'qq', key: 'x', facts: [] }] }, { scopes: [{ kind: 'group', key: 'x', facts: [{ id: 'a' }] }] }]) assert.equal(isProfile(bad), false)
})

test('drafts: 2 to 80 characters after folding spaces', () => {
  assert.equal(draftProblem(' a '), '至少写 2 个字')
  assert.equal(draftProblem('想做  agent'), null)
  assert.equal(draftProblem('长'.repeat(81)), '最多 80 个字')
})

test('optimistic changes undo in place and leave the others alone', () => {
  const p = profile(), spot = locate(p, 'a1')!
  const edited = withEdit(p, 'a2', '改过的', '2026-10-20T00:00:00Z')
  const a2 = locate(edited, 'a2')!.fact
  assert.deepEqual([a2.text, a2.origin, a2.expired], ['改过的', 'user', false])
  const gone = withoutFact(edited, 'a1')
  assert.equal(locate(gone, 'a1'), null)
  const back = withFact(gone, spot.scopeKey, spot.index, spot.fact)
  assert.deepEqual(back.scopes.find(s => s.key === 'ga')!.facts.map(f => [f.id, f.text]), [['a1', '合成条目 a1'], ['a2', '改过的']])
})

// The page, rendered with a stand-in for the API.
const win = new Window({ url: 'https://site.example/home/profile' })
const g = globalThis as typeof globalThis & Record<string, unknown>
const install = (key: string, value: unknown) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }) }
for (const [key, value] of Object.entries({
  window: win, document: win.document, HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, localStorage: win.localStorage,
  sessionStorage: win.sessionStorage, location: win.location, history: win.history, MutationObserver: win.MutationObserver, DocumentFragment: win.DocumentFragment,
  getComputedStyle: win.getComputedStyle.bind(win), IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0), cancelAnimationFrame: (id: number) => win.clearTimeout(id),
})) install(key, value)
const media = (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false } })
g.matchMedia = media
win.matchMedia = media as typeof win.matchMedia

let server: Profile | null = profile()
let postStatus = 200
let bound = true
let getStatus = 0 // non-zero: GET answers this status with a 503 error body (or a dropped connection when -1)
const posts: unknown[] = []
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
g.fetch = (async (url: string, init?: RequestInit) => {
  const target = String(url)
  if (target.includes('/api/auth/me')) return json({ loggedIn: true, tier: bound ? 'member' : 'email', email: 'r***@example.org', id: '11111111-2222-4333-8444-555555555555' })
  if (target.includes('/api/auth/qq')) return json(bound ? { bound: true, inGroup: true, boundAt: '2026-10-01T00:00:00Z' } : { bound: false })
  if (target.includes('/api/workspace/profile')) {
    if (getStatus && init?.method !== 'POST') {
      if (getStatus < 0) throw new TypeError('network down')
      return json({ error: '服务暂时不可用' }, getStatus)
    }
    if (!server) return json({ error: 'not found' }, 404)
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      posts.push(body)
      if (postStatus !== 200) return json({ error: postStatus === 400 ? '不要写号码' : '画像暂时不可用' }, postStatus)
      server = body.action === 'delete' ? withoutFact(server, body.id) : withEdit(server, body.id, body.text)
    }
    return json(server)
  }
  return json({}, 404)
}) as typeof fetch

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true }, appType: 'custom', logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { ProfilePage, ProfileSummary } = await vite.ssrLoadModule('/src/public/ProfilePage.tsx') as { ProfilePage: () => unknown; ProfileSummary: () => unknown }
after(async () => { await vite.close(); await win.happyDOM.abort() })

async function flush() { for (let i = 0; i < 30; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
async function mount(component: () => unknown) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(component)) })
  await flush()
  return { host, async unmount() { await act(async () => { root.unmount() }); host.remove() } }
}
const row = (host: HTMLElement, id: string) => host.querySelector(`[data-fact="${id}"]`) as HTMLElement | null
const button = (root: ParentNode, label: string) => {
  const el = [...root.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === label || b.textContent === label)
  assert.ok(el, label)
  return el as HTMLButtonElement
}
async function click(el: HTMLElement) { await act(async () => { el.click() }); await flush() }
async function type(el: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event)
  })
}

describe('the page', { concurrency: 1 }, () => {
  test('lists facts by source with their dates, basis and tags', async () => {
    server = profile(); bound = true
    const { host, unmount } = await mount(ProfilePage)
    assert.deepEqual([...host.querySelectorAll('section h2')].map(h => h.textContent), ['QQ 群 1', 'QQ 群 2', '网页'])
    const text = host.textContent ?? ''
    assert.match(text, /已暂停/)
    assert.match(text, /已作废/)
    assert.match(text, /2026-10-13 记下/)
    assert.match(text, /依据 1 次问答/)
    assert.match(text, /你问：示例问题 a1/)
    assert.doesNotMatch(text, /\b\d{5,}\b/, 'no group or QQ numbers')
    await unmount()
  })

  test('edit: shows at once, sends one edit, keeps the server answer', async () => {
    server = profile(); postStatus = 200; posts.length = 0
    const { host, unmount } = await mount(ProfilePage)
    await click(button(row(host, 'a1')!, '改写这一条'))
    const box = row(host, 'a1')!.querySelector('textarea') as HTMLTextAreaElement
    await type(box, '  在学 LangGraph  ')
    await click(button(row(host, 'a1')!, '保存'))
    assert.deepEqual(posts, [{ action: 'edit', id: 'a1', text: '在学 LangGraph' }])
    assert.match(row(host, 'a1')!.textContent ?? '', /在学 LangGraph/)
    assert.match(row(host, 'a1')!.textContent ?? '', /你改过/)
    await unmount()
  })

  test('edit refused: the old text comes back and the editor shows why', async () => {
    server = profile(); postStatus = 400; posts.length = 0
    const { host, unmount } = await mount(ProfilePage)
    await click(button(row(host, 'a1')!, '改写这一条'))
    await type(row(host, 'a1')!.querySelector('textarea') as HTMLTextAreaElement, '合成的一串 123456')
    await click(button(row(host, 'a1')!, '保存'))
    assert.equal(posts.length, 1)
    assert.equal((row(host, 'a1')!.querySelector('textarea') as HTMLTextAreaElement).value, '合成的一串 123456', 'the draft is kept')
    assert.equal(row(host, 'a1')!.querySelector('[role="alert"]')?.textContent, '不要写号码')
    await click(button(row(host, 'a1')!, '取消'))
    assert.match(row(host, 'a1')!.textContent ?? '', /合成条目 a1/)
    await unmount()
  })

  test('delete asks first; a failed delete puts the fact back where it was', async () => {
    server = profile(); postStatus = 503; posts.length = 0
    const { host, unmount } = await mount(ProfilePage)
    await click(button(row(host, 'a1')!, '删除这一条'))
    assert.equal(posts.length, 0, 'nothing is sent before the confirm')
    assert.match(row(host, 'a1')!.textContent ?? '', /不能恢复/)
    await click(button(row(host, 'a1')!, '删除'))
    assert.deepEqual(posts, [{ action: 'delete', id: 'a1' }])
    assert.ok(row(host, 'a1'), 'rolled back')
    assert.equal(row(host, 'a1')!.nextElementSibling?.getAttribute('data-fact'), 'a2', 'in its old place')
    postStatus = 200
    await click(button(row(host, 'a1')!, '删除这一条'))
    await click(button(row(host, 'a1')!, '删除'))
    assert.equal(row(host, 'a1'), null)
    await unmount()
  })

  test('empty: says what 夹夹 keeps, and offers binding to an email account', async () => {
    server = { scopes: [] }; bound = false
    const { host, unmount } = await mount(ProfilePage)
    const text = host.textContent ?? ''
    assert.match(text, /还没记下什么/)
    assert.match(text, /不旁听群聊/)
    assert.match(text, /不会给别人看/)
    assert.ok(host.querySelector('a[href="/account/bind"]'))
    await unmount()
    bound = true
    const member = await mount(ProfilePage)
    assert.equal(member.host.querySelector('a[href="/account/bind"]'), null)
    await member.unmount()
  })

  test('not open yet: the page says so and the workspace line stays hidden', async () => {
    server = null
    const page = await mount(ProfilePage)
    assert.match(page.host.textContent ?? '', /画像还没开放/)
    await page.unmount()
    const line = await mount(ProfileSummary)
    assert.equal(line.host.textContent, '')
    await line.unmount()
    server = profile()
    const shown = await mount(ProfileSummary)
    assert.match(shown.host.textContent ?? '', /夹夹记了 4 条/)
    assert.ok(shown.host.querySelector('a[href="/home/profile"]'))
    await shown.unmount()
  })

  test('503 or a dropped connection is an error with a retry, never the empty 「还没记下什么」', async () => {
    server = { scopes: [] }; bound = true
    for (const status of [503, -1]) {
      getStatus = status
      const { host, unmount } = await mount(ProfilePage)
      const text = host.textContent ?? ''
      assert.doesNotMatch(text, /还没记下什么/, `status ${status}`)
      assert.doesNotMatch(text, /画像还没开放/, `status ${status}: only a 404 means not open yet`)
      assert.ok(host.querySelector('[data-profile-state="error"]'), `status ${status}: explicit error state`)
      assert.match(text, status === 503 ? /服务暂时不可用（HTTP 503）/ : /网络连接失败/)
      assert.ok([...host.querySelectorAll('button')].some(b => b.textContent === '重试'))
      await unmount()
    }
    // Recovery: the retry button loads the page once the interface answers.
    getStatus = 503
    const { host, unmount } = await mount(ProfilePage)
    getStatus = 0
    await click(button(host, '重试'))
    assert.match(host.textContent ?? '', /还没记下什么/)
    assert.equal(host.querySelector('[data-profile-state="error"]'), null)
    await unmount()
  })

  test('an empty answer is the empty state, not an error', async () => {
    getStatus = 0; server = { scopes: [] }
    const { host, unmount } = await mount(ProfilePage)
    assert.match(host.textContent ?? '', /还没记下什么/)
    assert.equal(host.querySelector('[data-profile-state="error"]'), null)
    await unmount()
  })

  test('the workspace line stays hidden while the interface fails', async () => {
    getStatus = 503; server = profile()
    const line = await mount(ProfileSummary)
    assert.equal(line.host.textContent, '')
    await line.unmount()
    getStatus = 0
  })
})
