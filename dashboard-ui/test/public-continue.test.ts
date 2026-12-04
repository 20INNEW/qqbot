import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import { createTestServer } from './vite-test-server.ts'

const questionId = '1123456789abcdef01234567'
const qaPath = '/qa/11234567-question'
const win = new Window({ url: `https://site.example/discussions?id=${questionId}#public-discussion` })
for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'localStorage', 'sessionStorage', 'location', 'history', 'MutationObserver', 'DocumentFragment', 'CSS']) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? win : win[key as keyof Window], configurable: true, writable: true })
}
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true })
let scrolls = 0
win.HTMLElement.prototype.scrollIntoView = function () { if (this.id === 'public-discussion') scrolls++ }
const qa = { id: questionId, kind: 'qa', t: '2026-11-03T00:00:00Z', code: '11234567', path: qaPath, linkedBy: 'recorded', question: { id: questionId, speaker: '群友', text: '这是一条测试问题', t: '2026-11-03T00:00:00Z' }, answer: { id: 'answer-id', text: '这是一条测试回答', t: '2026-11-03T00:01:00Z' } }
let legacy = false
let related = [{ id: 'thread-1', body: '已有讨论', replyCount: 1, createdAt: '2026-11-03T00:00:00Z' }]
let relatedFail = false
let posted: Record<string, unknown> | undefined
const entry = { id: 'entry-1', title: '答案标题', conclusion: '结论', type: 'method', points: [], sourceIds: ['legacy-id', questionId], relatedIds: [], revisions: [] }
globalThis.fetch = async (url, init) => {
  if (init?.method === 'POST') { posted = JSON.parse(String(init.body)); return Response.json({ status: 'pending' }, { status: 202 }) }
  const u = new URL(String(url), location.origin)
  if (u.pathname === '/api/public/meta') return Response.json({ enabled: true, environment: 'staging' })
  if (u.pathname === '/api/agent/quota') return Response.json({ tier: 'account', limit: 20, remaining: 20 })
  if (u.pathname === '/api/auth/me') return Response.json({ loggedIn: true, tier: 'email', email: 'member@example.test' })
  if (u.pathname === '/api/public/conversations') return Response.json({ items: u.searchParams.get('id') === 'legacy-id' ? [] : legacy ? [{ kind: 'standalone', id: questionId, t: qa.t, message: { ...qa.question, role: 'user' } }] : [qa], total: 1 })
  if (u.pathname === '/api/public/messages') return Response.json({ items: u.searchParams.get('ids') === questionId ? [{ ...qa.question, role: 'user' }] : [] })
  if (u.pathname === '/api/public/entries') return Response.json({ items: u.searchParams.has('id') ? [entry] : [], total: 1 })
  if (u.pathname === '/api/public/discussions') return relatedFail ? Response.json({ error: '暂时不可用' }, { status: 503 }) : Response.json({ items: related, total: related.length, page: Number(u.searchParams.get('page') || 1), pageSize: Number(u.searchParams.get('pageSize') || 20) })
  return Response.json({ items: [] })
}
const vite = await createTestServer({ configFile: path.join(import.meta.dirname, '../vite.config.ts'), server: { middlewareMode: true }, appType: 'custom', logLevel: 'error', ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] } })
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { QaPage } = await vite.ssrLoadModule('/src/public/QaPage.tsx')
const { PublicSite } = await vite.ssrLoadModule('/src/public/PublicSite.tsx')
const { CommunityPage } = await vite.ssrLoadModule('/src/public/CommunityPage.tsx')
const { EntryPage } = await vite.ssrLoadModule('/src/public/EntryPage.tsx')
const flush = async () => { for (let i = 0; i < 16; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }

test('Q&A continues directly into the community while its private AI area stays separate', async () => {
  history.replaceState(null, '', `/discussions?id=${questionId}`)
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(QaPage, { id: questionId }))); await flush()
    assert.equal(!!host.querySelector('[aria-label="群友提问"]'), true)
    assert.equal(!!host.querySelector('[aria-label="夹夹回答"]'), true)
    assert.equal(host.querySelector('[aria-label="关联的公开讨论"] a')?.getAttribute('href'), '/community?id=thread-1')
    const shortcut = [...host.querySelectorAll('a')].find(a => a.textContent === '继续讨论')!
    assert.equal(shortcut.getAttribute('href'), `/community?sourceId=${questionId}`)
    assert.equal(!!host.querySelector('#public-discussion'), false, 'public writing lives in the community')
    assert.equal(!!host.querySelector('[aria-label="私下问夹夹"]'), true)
  } finally { await act(async () => root.unmount()); host.remove() }
})

test('an answer shortcut skips unpaired legacy sources and opens a real public Q&A participation area', async () => {
  history.replaceState(null, '', '/entries?id=entry-1')
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(EntryPage, { id: 'entry-1' }))); await flush()
    const area = host.querySelector('[aria-label="原始讨论快捷入口"]')!
    assert.equal(area.querySelector('a')?.getAttribute('href'), `/community?sourceId=${questionId}`)
    assert.equal(!!area.querySelector('[aria-label="私下问夹夹"]'), false)
    assert.equal([...host.querySelectorAll('a')].filter(a => a.textContent === '继续讨论').length, 1)
    assert.equal([...host.querySelectorAll('a')].filter(a => a.textContent === '打开原始讨论').length, 1)
    assert.match(host.querySelector('[aria-label="私下问夹夹"]')?.textContent ?? '', /仅自己可见/)
  } finally { await act(async () => root.unmount()); host.remove() }
})

test('an answer backed by a standalone public message keeps direct source and continuation links', async () => {
  legacy = true
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(EntryPage, { id: 'entry-1' }))); await flush()
    const area = host.querySelector('[aria-label="原始讨论快捷入口"]')!
    assert.equal(area.querySelector('a')?.getAttribute('href'), `/community?sourceId=${questionId}`)
    assert.equal([...area.querySelectorAll('a')].some(a => a.textContent === '打开原始讨论'), false)
    assert.equal([...host.querySelectorAll('a')].filter(a => a.textContent === '继续讨论').length, 1)
    assert.equal([...host.querySelectorAll('a')].filter(a => a.textContent === '打开原始讨论').length, 1)
  } finally { await act(async () => root.unmount()); host.remove(); legacy = false }
})

test('a standalone source can submit a real public discussion without a fabricated answer ID', async () => {
  legacy = true; posted = undefined; const saved = related; related = []
  history.replaceState(null, '', `/community?sourceId=${questionId}`)
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(CommunityPage, { id: '' }))); await flush()
    const field = host.querySelector<HTMLTextAreaElement>('textarea')!
    assert.equal(!!field, true)
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '继续讨论原始发言')
      field.dispatchEvent(new win.Event('input', { bubbles: true }))
    }); await flush()
    const submit = [...host.querySelectorAll('button')].find(b => b.textContent === '提交审核')!
    await act(async () => submit.click()); await flush()
    assert.equal(posted?.sourceId, questionId)
    assert.equal(posted?.answerId, undefined)
    assert.match(host.querySelector('[aria-label="发起社区讨论"]')?.textContent ?? '', /已提交/)
  } finally { await act(async () => root.unmount()); host.remove(); legacy = false; related = saved }
})

test('one existing community discussion opens directly rather than opening the raw source again', async () => {
  history.replaceState(null, '', `/community?sourceId=${questionId}`)
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(CommunityPage, { id: '' }))); await flush()
    assert.equal(location.pathname + location.search, '/community?id=thread-1')
    assert.equal(!!host.querySelector('textarea'), false, 'do not offer a duplicate root thread')
  } finally { await act(async () => root.unmount()); host.remove() }
})

test('multiple existing discussions offer a community choice; a failed list never pretends to be empty', async () => {
  history.replaceState(null, '', `/community?sourceId=${questionId}`)
  const saved = related; related = [...related, { ...related[0], id: 'thread-2', body: '另一条讨论' }]
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(CommunityPage, { id: '' }))); await flush()
    assert.equal(host.querySelectorAll('[aria-label="相关社区讨论"] a').length, 2)
    assert.equal(host.querySelector('details')?.open, false)
    assert.equal(location.pathname, '/community')
  } finally { await act(async () => root.unmount()); host.remove(); related = saved }
  relatedFail = true
  const failedHost = document.createElement('div'); document.body.append(failedHost)
  const failedRoot = createRoot(failedHost)
  try {
    await act(async () => failedRoot.render(createElement(CommunityPage, { id: '' }))); await flush()
    assert.equal(!!failedHost.querySelector('textarea'), false)
    assert.match(failedHost.textContent!, /社区讨论暂时无法加载/)
    assert.equal(failedHost.textContent!.includes('登录后'), false)
  } finally { await act(async () => failedRoot.unmount()); failedHost.remove(); relatedFail = false }
})

test('old participation anchors also redirect to the community', async () => {
  history.replaceState(null, '', `/discussions?id=${questionId}#public-discussion`)
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(PublicSite))); await flush()
    assert.equal(location.pathname + location.search, '/community?id=thread-1')
  } finally { await act(async () => root.unmount()); host.remove() }
})

after(async () => { await vite.close(); await win.happyDOM.close() })
