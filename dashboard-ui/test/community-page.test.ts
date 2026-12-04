import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import { createTestServer } from './vite-test-server.ts'

const win = new Window({ url: 'https://site.example/community?id=thread-1' })
for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'localStorage', 'sessionStorage', 'location', 'history', 'MutationObserver', 'DocumentFragment', 'CSS']) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? win : win[key as keyof Window], configurable: true, writable: true })
}
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true })
const detail = { discussion: { id: 'thread-1', postId: 'root', questionId: '1123456789abcdef01234567', question: '合成问题', answer: '合成回答', body: '主帖正文', createdAt: '2026-11-03T00:00:00Z' }, posts: [
  { id: 'reply', parentId: 'root', body: '较早排序的回复', createdAt: '2026-11-03T00:00:00Z' },
  { id: 'root', parentId: null, body: '主帖正文', createdAt: '2026-11-03T00:00:00Z' },
] }
let submitStatus = 202
const signedIn = () => Response.json({ loggedIn: true, tier: 'email', id: 'member-1', email: 'member@example.test' })
let readAuth = async () => signedIn()
globalThis.fetch = async (url, init) => {
  if (String(url).includes('/api/auth/me')) return readAuth()
  if (String(url).includes('/api/public/meta')) return Response.json({ enabled: true, environment: 'staging' })
  if (String(url).includes('/api/agent/quota')) return Response.json({ tier: 'account', limit: 20, remaining: 20 })
  if (init?.method === 'POST') return Response.json(submitStatus === 202 ? { status: 'pending' } : { error: '今天提交次数已达上限' }, { status: submitStatus })
  return Response.json(detail)
}
const vite = await createTestServer({ configFile: path.join(import.meta.dirname, '../vite.config.ts'), server: { middlewareMode: true }, appType: 'custom', logLevel: 'error', ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] } })
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { CommunityPage } = await vite.ssrLoadModule('/src/public/CommunityPage.tsx')
const { parseRoute } = await vite.ssrLoadModule('/src/public/route.ts')
const { PublicSite } = await vite.ssrLoadModule('/src/public/PublicSite.tsx')
const { accountChanged } = await vite.ssrLoadModule('/src/public/use-account.ts')
const flush = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }

test('community keeps the root independent of post order and links the exact public source', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(CommunityPage, { id: 'thread-1' }))); await flush()
    assert.equal(host.textContent!.split('主帖正文').length - 1, 1)
    assert.match(host.textContent!, /较早排序的回复/)
    assert.equal(host.querySelector('[aria-label="讨论来源"]')?.textContent!.includes('主帖正文'), false)
    assert.equal(host.querySelector('[aria-label="讨论主帖"]')?.textContent!.includes('主帖正文'), true)
    assert.equal(host.querySelector('[aria-label="公开回复"]')?.querySelectorAll('li').length, 1)
    assert.match(host.textContent!, /注销账号不会自动删除已公开的发言/)
    const link = [...host.querySelectorAll('a')].find(a => a.textContent!.includes('打开原始讨论'))!
    assert.match(link.getAttribute('href')!, /1123456789abcdef01234567/)
    const source = new URL(link.href)
    assert.deepEqual(parseRoute(source.pathname, source.search), { page: 'qa', id: detail.discussion.questionId })
  } finally { await act(async () => root.unmount()); host.remove() }
})

test('source continuation presents the original question and answer as chat bubbles', async () => {
  const originalPath = location.pathname + location.search
  history.replaceState(null, '', `/community?sourceId=${detail.discussion.questionId}`)
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/api/public/conversations')) return Response.json({ items: [{ id: detail.discussion.questionId, kind: 'qa', question: { speaker: '群友', role: 'user', text: '原始问题内容' }, answer: { speaker: '夹夹', role: 'bot', text: '原始回答内容' } }] })
    if (String(url).includes('/api/public/discussions')) return Response.json({ items: [] })
    return originalFetch(url, init)
  }
  try {
    await act(async () => root.render(createElement(PublicSite))); await flush()
    const source = host.querySelector('[aria-label="原始问答对话"]')!
    assert.ok(source)
    assert.match(source.textContent!, /原始问题内容/)
    assert.match(source.textContent!, /原始回答内容/)
    assert.equal(source.querySelectorAll('[aria-label="群友提问"], [aria-label="夹夹回答"]').length, 2)
    assert.ok(host.querySelector('[aria-label="发起社区讨论"] textarea'))
    assert.match(host.querySelector('[aria-label="发起社区讨论"]')!.textContent!, /注销账号不会自动删除已公开的发言/)
  } finally { await act(async () => root.unmount()); host.remove(); globalThis.fetch = originalFetch; history.replaceState(null, '', originalPath); window.dispatchEvent(new win.PopStateEvent('popstate')) }
})

test('source continuation resolves an answer message id to its Q&A conversation', async () => {
  const originalPath = location.pathname + location.search
  const answerId = '223456789abcdef012345678'
  history.replaceState(null, '', `/community?sourceId=${answerId}`)
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const originalFetch = globalThis.fetch
  let discussionQuery = ''
  globalThis.fetch = async (url, init) => {
    const target = new URL(String(url), location.origin)
    if (target.pathname === '/api/public/conversations') return Response.json({ items: [{
      id: detail.discussion.questionId,
      path: '/qa/11234567-original-question',
      kind: 'qa',
      question: { id: detail.discussion.questionId, speaker: '群友', role: 'user', text: '回答来源对应的问题' },
      answer: { id: answerId, speaker: '夹夹', role: 'bot', text: '这是原始回答' },
    }] })
    if (target.pathname === '/api/public/discussions') { discussionQuery = target.search; return Response.json({ items: [] }) }
    return originalFetch(url, init)
  }
  try {
    await act(async () => root.render(createElement(PublicSite))); await flush()
    const source = host.querySelector('[aria-label="原始问答对话"]')!
    assert.ok(source)
    assert.match(source.textContent!, /回答来源对应的问题/)
    assert.match(source.textContent!, /这是原始回答/)
    assert.equal(new URLSearchParams(discussionQuery).get('answerId'), answerId)
    const original = [...host.querySelectorAll('a')].find(a => a.textContent!.includes('查看原始讨论'))!
    assert.equal(original.getAttribute('href'), '/qa/11234567-original-question')
  } finally { await act(async () => root.unmount()); host.remove(); globalThis.fetch = originalFetch; history.replaceState(null, '', originalPath); window.dispatchEvent(new win.PopStateEvent('popstate')) }
})

test('reply success remains on the page with pending feedback; rejection retains the draft', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(CommunityPage, { id: 'thread-1' }))); await flush()
    const textarea = host.querySelector('textarea')!
    const enter = async (text: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, text)
        textarea.dispatchEvent(new win.Event('input', { bubbles: true }))
      }); await flush()
    }
    await enter('一条等待审核的回复')
    await act(async () => host.querySelector('button')!.click()); await flush()
    assert.match(host.querySelector('[role="status"]')?.textContent ?? '', /审核通过后/)
    assert.equal(textarea.value, '')
    submitStatus = 429
    await enter('保留这条草稿')
    await act(async () => host.querySelector('button')!.click()); await flush()
    assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /今天提交次数已达上限/)
    assert.equal(textarea.value, '保留这条草稿')
  } finally { await act(async () => root.unmount()); host.remove() }
})
test('a signed-in header and community reuse one identity request even if another read would stall', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  let calls = 0, release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  readAuth = async () => { if (++calls > 1) await pending; return signedIn() }
  try {
    await act(async () => root.render(createElement(PublicSite))); await flush()
    assert.equal(!!host.querySelector('a[aria-label^="账号设置"]'), true)
    assert.equal([...host.querySelectorAll('a')].some(a => a.textContent!.includes('登录后参与讨论')), false)
    assert.equal(!!host.querySelector('textarea'), true)
    assert.equal(calls, 1)
  } finally { release(); await act(async () => root.unmount()); host.remove(); readAuth = async () => signedIn() }
})

test('an unfinished identity check never offers another login', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  let release!: () => void
  readAuth = () => new Promise(resolve => { release = () => resolve(signedIn()) })
  try {
    await act(async () => root.render(createElement(CommunityPage, { id: 'thread-1' }))); await flush()
    assert.equal([...host.querySelectorAll('a')].some(a => a.textContent!.includes('登录后参与讨论')), false)
    assert.match(host.textContent!, /正在确认登录状态/)
    await act(async () => release()); await flush()
    assert.equal(!!host.querySelector('textarea'), true)
  } finally { release?.(); await act(async () => root.unmount()); host.remove(); readAuth = async () => signedIn() }
})

test('an unavailable auth endpoint offers a state check, not a login; retry recovers the composer', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  readAuth = async () => Response.json({ error: 'temporarily unavailable' }, { status: 503 })
  try {
    await act(async () => root.render(createElement(CommunityPage, { id: 'thread-1' }))); await flush()
    assert.equal(host.textContent!.includes('登录后参与讨论'), false)
    const retry = [...host.querySelectorAll('button')].find(b => b.textContent === '重新检查登录状态')!
    assert.equal(!!retry, true)
    readAuth = async () => signedIn()
    await act(async () => retry.click()); await flush()
    assert.equal(!!host.querySelector('textarea'), true)
  } finally { await act(async () => root.unmount()); host.remove(); readAuth = async () => signedIn() }
})

test('a real logout updates both header and composer from one new identity read', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  let calls = 0
  readAuth = async () => { calls++; return signedIn() }
  try {
    await act(async () => root.render(createElement(PublicSite))); await flush()
    assert.equal(calls, 1)
    assert.equal(!!host.querySelector('textarea'), true)
    readAuth = async () => { calls++; return Response.json({ loggedIn: false }) }
    await act(async () => accountChanged()); await flush()
    assert.equal(calls, 2)
    assert.equal(!!host.querySelector('a[aria-label^="账号设置"]'), false)
    assert.equal(!!host.querySelector('textarea'), false)
    assert.equal(host.textContent!.includes('登录后参与讨论'), true)
  } finally { await act(async () => root.unmount()); host.remove(); readAuth = async () => signedIn() }
})

test('a rejected reply rechecks identity and retains its draft without redirecting', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  submitStatus = 401
  const pathBefore = location.pathname + location.search
  try {
    await act(async () => root.render(createElement(CommunityPage, { id: 'thread-1' }))); await flush()
    const textarea = host.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '身份检查时保留的草稿')
      textarea.dispatchEvent(new win.Event('input', { bubbles: true }))
    }); await flush()
    await act(async () => host.querySelector('button')!.click()); await flush()
    assert.equal(location.pathname + location.search, pathBefore)
    assert.equal(host.querySelector('textarea')?.value, '身份检查时保留的草稿')
    assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /草稿已保留/)
  } finally { await act(async () => root.unmount()); host.remove(); submitStatus = 202 }
})

test('a failed visibility refresh hides stale discussion content and supports retry', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const originalFetch = globalThis.fetch
  let unavailable = false
  globalThis.fetch = async (url, init) => String(url).includes('/api/public/discussions') && unavailable
    ? Response.json({ error: 'temporarily unavailable' }, { status: 503 }) : originalFetch(url, init)
  try {
    await act(async () => root.render(createElement(CommunityPage, { id: 'thread-1' }))); await flush()
    assert.equal(!!host.querySelector('[aria-label="讨论主帖"]'), true)
    unavailable = true
    await act(async () => document.dispatchEvent(new win.Event('visibilitychange'))); await flush()
    assert.equal(!!host.querySelector('[aria-label="讨论主帖"]'), false)
    const retry = [...host.querySelectorAll('button')].find(button => button.textContent === '重新加载讨论')!
    assert.equal(!!retry, true)
    unavailable = false
    await act(async () => retry.click()); await flush()
    assert.equal(!!host.querySelector('[aria-label="讨论主帖"]'), true)
  } finally { await act(async () => root.unmount()); host.remove(); globalThis.fetch = originalFetch }
})

test('community feedback includes a stable discussion and post locator', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(CommunityPage, { id: 'thread-1' }))); await flush()
    assert.equal([...host.querySelectorAll('button')].some(button => button.textContent === '下线主帖'), false)
    const report = [...host.querySelectorAll('button')].find(button => button.textContent === '举报或申请撤回')!
    assert.equal(!!report, true)
    await act(async () => report.click()); await flush()
    const form = host.querySelector('[aria-label="讨论反馈"] textarea') as HTMLTextAreaElement
    assert.match(form.value, /community\?id=thread-1/)
    assert.match(form.value, /主帖：root/)
  } finally { await act(async () => root.unmount()); host.remove() }
})

test('administrators can withdraw a public reply through the moderation endpoint', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const originalFetch = globalThis.fetch
  let submitted: unknown
  readAuth = async () => Response.json({ loggedIn: true, tier: 'email', id: 'admin-1', email: 'admin@example.test', isAdmin: true })
  globalThis.fetch = async (url, init) => {
    if (String(url) === '/api/public-review' && init?.method === 'POST') {
      submitted = JSON.parse(String(init.body)); return Response.json({ ok: true })
    }
    return originalFetch(url, init)
  }
  try {
    await act(async () => root.render(createElement(CommunityPage, { id: 'thread-1' }))); await flush()
    const withdraw = [...host.querySelectorAll('button')].find(button => button.textContent === '下线回复')!
    assert.equal(!!withdraw, true)
    await act(async () => withdraw.click()); await flush()
    assert.deepEqual(submitted, { kind: 'discussion_post', id: 'reply', action: 'withdraw' })
    assert.match(host.textContent!, /已下线/)
  } finally { await act(async () => root.unmount()); host.remove(); globalThis.fetch = originalFetch; readAuth = async () => signedIn() }
})

after(async () => { await vite.close(); await win.happyDOM.close() })
