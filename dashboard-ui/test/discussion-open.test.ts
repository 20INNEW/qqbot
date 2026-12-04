/** Opening /discussions?id= for a 群友讨论 selects that tab and that row (#582); the tab title of a Q&A (#791). */
import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'

const DISCUSS_ID = 's-discuss'
const QA_ID = 'a'.repeat(24)
const win = new Window({ url: `http://127.0.0.1:4319/discussions?id=${DISCUSS_ID}` })
const install = (key: string, value: unknown) => {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
}
install('window', win)
install('document', win.document)
install('HTMLElement', win.HTMLElement)
install('Element', win.Element)
install('Node', win.Node)
install('navigator', win.navigator)
install('location', win.location)
install('history', win.history)
install('MutationObserver', win.MutationObserver)
install('DocumentFragment', win.DocumentFragment)
install('getComputedStyle', win.getComputedStyle.bind(win))
install('requestAnimationFrame', (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0))
install('cancelAnimationFrame', (id: number) => win.clearTimeout(id))
install('CSS', { escape: (value: string) => String(value).replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) })
install('IS_REACT_ACT_ENVIRONMENT', true)

const discuss = {
  kind: 'standalone', id: DISCUSS_ID, t: '2026-10-11T02:00:00.000Z',
  message: { id: DISCUSS_ID, t: '2026-10-11T02:00:00.000Z', role: 'user', speaker: '群友', text: '合成讨论：记忆要不要单独做一个 agent' },
}
const qa = {
  kind: 'qa', id: QA_ID, t: '2026-10-13T01:00:00.000Z', linkedBy: 'recorded',
  question: { id: `${QA_ID}-q`, t: '2026-10-13T01:00:00.000Z', role: 'user', speaker: '小鹿', text: '什么时候该把一个 agent 拆成多个？' },
  answer: { id: `${QA_ID}-a`, t: '2026-10-13T01:00:40.000Z', role: 'bot', speaker: '夹夹', text: '先别急着拆。' },
}
const list = (items: unknown[], counts: { qaCount: number; otherCount: number }) => Response.json({ items, total: items.length, page: 1, pageSize: 20, ...counts })

const g = globalThis as typeof globalThis & { fetch: typeof fetch }
g.fetch = (async (url: string) => {
  const target = String(url)
  if (target.includes('/api/auth/me')) return Response.json({ loggedIn: false })
  if (target.includes('/api/public/entry-stats')) return Response.json({ total: 0, newThisWeek: 0, updatedThisWeek: 0, hotTopics: [] })
  if (target.includes('/api/public/topics')) return Response.json({ items: [] })
  if (target.includes('/api/public/conversations')) {
    const params = new URL(target, 'http://127.0.0.1').searchParams
    const id = params.get('id')
    if (id === DISCUSS_ID) return Response.json({ items: [discuss], total: 1, page: 1, pageSize: 1, qaCount: 1, otherCount: 1, index: 0 })
    if (id === QA_ID) return Response.json({ items: [qa], total: 1, page: 1, pageSize: 1, qaCount: 1, otherCount: 1, index: 0 })
    if (params.get('view') === 'other') return list([discuss], { qaCount: 1, otherCount: 1 })
    return list([qa], { qaCount: 1, otherCount: 1 })
  }
  return new Response('{"error":"no"}', { status: 404, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const page = await vite.ssrLoadModule('/src/public/QaPage.tsx') as { QaPage: (props: { id: string }) => unknown }

async function flush() {
  for (let i = 0; i < 30; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function tab(label: string) {
  return [...document.querySelectorAll('[role="tab"]')].find(item => item.textContent?.startsWith(label))
}

async function render(id: string) {
  win.history.replaceState(null, '', `/discussions?id=${id}`)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(page.QaPage, { id })) })
  await flush()
  return async () => { await act(async () => { root.unmount() }); host.remove() }
}

describe('a discussion address opens its own tab', { concurrency: 1 }, () => {
  test('群友讨论 is selected and its row is current', async () => {
    const unmount = await render(DISCUSS_ID)
    const discussion = tab('群友讨论')
    const answers = tab('一问一答')
    assert.ok(discussion)
    assert.ok(answers)
    assert.equal(discussion.getAttribute('aria-selected'), 'true')
    assert.equal(answers.getAttribute('aria-selected'), 'false')
    assert.match(discussion.textContent ?? '', /1/)
    const row = document.getElementById(`qa-row-${DISCUSS_ID}`)
    assert.ok(row)
    assert.equal(row.getAttribute('aria-current'), 'true')
    assert.match(row.textContent ?? '', /记忆要不要/)
    await unmount()
  })

  test('a Q&A address stays on 一问一答 and selects that row', async () => {
    const unmount = await render(QA_ID)
    assert.equal(tab('一问一答')?.getAttribute('aria-selected'), 'true')
    assert.equal(tab('群友讨论')?.getAttribute('aria-selected'), 'false')
    const row = document.getElementById(`qa-row-${QA_ID}`)
    assert.ok(row)
    assert.equal(row.getAttribute('aria-current'), 'true')
    await unmount()
  })
})

describe('the tab title of a discussion (#791)', { concurrency: 1 }, () => {
  const LIST_TITLE = '原始讨论 · 夹夹'
  test('a Q&A detail is titled by its question, and leaving it restores the list title', async () => {
    document.title = LIST_TITLE
    const unmount = await render(QA_ID)
    assert.equal(document.title, '什么时候该把一个 agent 拆成多个？ · 夹夹')
    await unmount()
    assert.equal(document.title, LIST_TITLE)
  })

  test('a title another page set is not undone when the detail goes away', async () => {
    const unmount = await render(QA_ID)
    document.title = '答案 · 夹夹'
    await unmount()
    assert.equal(document.title, '答案 · 夹夹')
  })

  test('the list and a 群友讨论 keep the list title', async () => {
    document.title = LIST_TITLE
    const unmount = await render(DISCUSS_ID)
    assert.equal(document.title, LIST_TITLE)
    await unmount()
    win.history.replaceState(null, '', '/discussions')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => { root.render(createElement(page.QaPage, { id: '' })) })
    await flush()
    assert.equal(document.title, LIST_TITLE)
    await act(async () => { root.unmount() })
    host.remove()
  })
})

after(async () => { await vite.close() })
