/** Admin support list (#537): descriptions render, identity fields do not, and a non-admin is refused. */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { isSupportList, supportItems, attachmentHref } from '../src/admin/support-inbox.ts'

const EMAIL = 'reader@example.org'
const QQ = '10001'
const FILE_NAME = 'secret-shot.png'
const OBJECT_KEY = 'ab'.repeat(32)
const ID = '11111111-1111-4111-8111-111111111111'
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const FILE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const clean = {
  items: [{
    id: ID,
    createdAt: '2026-10-12T03:00:00.000Z',
    description: '合成反馈：页面打不开，刷新后还是空白。',
    userId: USER,
    email: EMAIL,
    qq: QQ,
    attachments: [{ id: FILE, contentType: 'image/png', size: 2048, filename: FILE_NAME, objectKey: OBJECT_KEY }],
  }],
}

test('the list keeps the description and drops a file name, an object key, an email and a QQ number', () => {
  assert.equal(isSupportList(clean), true)
  const [item] = supportItems(clean)!
  assert.deepEqual(Object.keys(item).sort(), ['attachments', 'createdAt', 'description', 'id', 'userId'])
  assert.deepEqual(Object.keys(item.attachments[0]).sort(), ['contentType', 'id', 'size'])
  const dumped = JSON.stringify(item)
  assert.equal(dumped.includes(EMAIL), false)
  assert.equal(dumped.includes(QQ), false)
  assert.equal(dumped.includes(FILE_NAME), false)
  assert.equal(dumped.includes(OBJECT_KEY), false)
  assert.equal(supportItems({ items: [{ ...clean.items[0], userId: EMAIL }] }), null)
  assert.equal(attachmentHref(FILE, { href: `/api/support/attachments/${FILE}?exp=1&sig=abc` }), `/api/support/attachments/${FILE}?exp=1&sig=abc`)
  assert.equal(attachmentHref(FILE, { href: 'https://evil.example/file' }), null)
  assert.equal(attachmentHref(FILE, { href: `/api/support/attachments/${OBJECT_KEY}` }), null)
})

const win = new Window({ url: 'http://127.0.0.1:4319/admin' })
const g = globalThis as typeof globalThis & Record<string, unknown>
const install = (key: string, value: unknown) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }) }
install('window', win)
install('document', win.document)
install('HTMLElement', win.HTMLElement)
install('Element', win.Element)
install('Node', win.Node)
install('DocumentFragment', win.DocumentFragment)
install('MutationObserver', win.MutationObserver)
install('getComputedStyle', win.getComputedStyle.bind(win))
install('requestAnimationFrame', (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0))
install('cancelAnimationFrame', (id: number) => win.clearTimeout(id))
install('IS_REACT_ACT_ENVIRONMENT', true)
win.matchMedia = ((query: string) => ({
  matches: query.includes('min-width: 1024px'), media: query, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false },
})) as typeof win.matchMedia
const calls: { url: string; method: string; body?: string }[] = []
let mode: 'ok' | 'denied' = 'ok'
g.fetch = (async (url: string, init?: RequestInit) => {
  calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? String(init.body) : undefined })
  if (mode === 'denied') return Response.json({ error: '未登录' }, { status: 401 })
  if (String(url).endsWith('/link')) return Response.json({ href: `/api/support/attachments/${FILE}?exp=1&sig=synthetic` })
  return Response.json(clean)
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
const { SupportInbox } = await vite.ssrLoadModule('/src/admin/SupportInbox.tsx') as { SupportInbox: () => unknown }
after(() => vite.close())

async function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(SupportInbox)) })
  return {
    host,
    async click(label: string) {
      const button = [...host.querySelectorAll('button')].find(node => node.textContent === label)
      assert.ok(button, label)
      await act(async () => { button.click() })
    },
    async unmount() { await act(async () => { root.unmount() }); host.remove() },
  }
}

test('an admin sees the description and can open the image; a non-admin is refused', async () => {
  mode = 'ok'
  calls.length = 0
  const view = await mount()
  const text = view.host.textContent ?? ''
  assert.match(text, /合成反馈：页面打不开/)
  assert.match(text, new RegExp(USER))
  assert.equal(text.includes(EMAIL), false)
  assert.equal(text.includes(QQ), false)
  assert.equal(text.includes(FILE_NAME), false)
  assert.equal(text.includes(OBJECT_KEY), false)
  assert.equal(calls[0]?.url, '/api/support/reports?scope=admin')
  await view.click('打开图片')
  const link = calls.find(call => call.url.endsWith('/link'))
  assert.equal(link?.method, 'POST')
  assert.equal(link?.body?.includes(FILE_NAME), false)
  assert.equal(link?.body?.includes(OBJECT_KEY), false)
  const img = view.host.querySelector('img')
  assert.equal(img?.getAttribute('src'), `/api/support/attachments/${FILE}?exp=1&sig=synthetic`)
  assert.equal(img?.getAttribute('alt'), '反馈附图')
  await view.unmount()

  mode = 'denied'
  calls.length = 0
  const refused = await mount()
  const denied = refused.host.textContent ?? ''
  assert.match(denied, /未登录/)
  assert.equal(denied.includes('页面打不开'), false)
  assert.equal(denied.includes(EMAIL), false)
  await refused.unmount()
})
