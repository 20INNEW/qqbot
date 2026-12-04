/** Admin 「系统健康」(#1098): three card states, CSV, and no identity fields. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { parseHealth, reportsCsv, trendCsv } from '../src/admin/health.ts'
import { isHealthWire, isOpsDetailWire, normalizeHealth, normalizeHealthOps } from '../src/admin/wire.ts'

const ASOF = '2026-10-23T02:40:00.000Z'
// Shaped like src/admin-metrics/health.ts and gateway/worker/admin-metrics-ops.js; test/admin-metrics-contract.ts pins
// that against the real handlers. Rows are invented. Extra fields are sent on purpose: the tab must never draw them.
const cmp = (current: number, previous: number) => ({ current, previous, ratio: previous ? (current - previous) / previous : null })
const head = (section: string) => ({
  section, zone: 'Australia/Melbourne', from: '2026-10-17', to: '2026-10-23', previous: { from: '2026-10-10', to: '2026-10-16' }, asOf: ASOF,
})

const healthBody = {
  ...head('health'),
  groupId: 'synthetic-group', email: 'not-shown@example.com', userId: 'synthetic-user', qq: 10001,
  web: { failed: cmp(3, 1), timeout: cmp(1, 0), days: [{ day: '2026-10-23', failed: 2, timeout: 1 }] },
  group: { failed: cmp(1, 4), timeout: cmp(0, 2), fallback: cmp(2, 5), days: [{ day: '2026-10-23', failed: 1, timeout: 0, fallback: 1 }] },
  alerts: { groups: 3, ingestFailures: 4, ingestAlerted: 1, mentionAlerted: 0 },
}

const opsBody = {
  ...head('ops'),
  email: 'not-shown@example.com',
  reports: {
    runs: {
      total: 3, published: 1, byStatus: { failed: 1, review_accepted: 1, review_pending: 1 }, byReason: { coverage_raw_incomplete: 1 },
      previousTotal: 3, previousPublished: 2, delta: 0, publishedDelta: -1, groupId: 'synthetic-group', reportId: 'ab'.repeat(16),
    },
    deliveries: {
      byState: { sending: 0, sent: 1, failed: 1, unknown: 0 }, previousByState: { sending: 0, sent: 2, failed: 0, unknown: 0 },
      successRate: 0.5, previousSuccessRate: 1, delta: -0.5,
    },
  },
  mail: {
    subscribers: { enabled: 9, byKind: { weekly: 6, release: 3 }, updated: 2, previousUpdated: 1, delta: 1 },
    deliveries: {
      byStatus: { sending: 1, sent: 28, failed: 3 }, previousByStatus: { sending: 0, sent: 30, failed: 1 },
      successRate: 0.9, previousSuccessRate: 0.97, delta: -0.07,
    },
  },
}

const emptyHealth = {
  ...head('health'),
  web: { failed: cmp(0, 0), timeout: cmp(0, 0), days: [] },
  group: { failed: cmp(0, 0), timeout: cmp(0, 0), fallback: cmp(0, 0), days: [] },
  alerts: { groups: 0, ingestFailures: 0, ingestAlerted: 0, mentionAlerted: 0 },
}

const emptyOps = {
  ...head('ops'),
  reports: {
    runs: { total: 0, published: 0, byStatus: {}, byReason: {}, previousTotal: 0, previousPublished: 0, delta: 0, publishedDelta: 0 },
    deliveries: { byState: { sending: 0, sent: 0, failed: 0, unknown: 0 }, previousByState: { sending: 0, sent: 0, failed: 0, unknown: 0 }, successRate: null, previousSuccessRate: null, delta: null },
  },
  mail: {
    subscribers: { enabled: 0, byKind: { weekly: 0, release: 0 }, updated: 0, previousUpdated: 0, delta: 0 },
    deliveries: { byStatus: { sending: 0, sent: 0, failed: 0 }, previousByStatus: { sending: 0, sent: 0, failed: 0 }, successRate: null, previousSuccessRate: null, delta: null },
  },
}

test('the Worker bodies map to the cards, keep counts and drop group, account and report ids', () => {
  assert.equal(isHealthWire(healthBody), true)
  assert.equal(isOpsDetailWire(opsBody), true)
  const health = normalizeHealth(healthBody)
  const ops = normalizeHealthOps(opsBody)
  assert.ok(parseHealth(health))
  assert.equal(JSON.stringify(health).includes('synthetic-group'), false)
  assert.equal(JSON.stringify(ops).includes('not-shown@example.com'), false)
  assert.equal(JSON.stringify(ops).includes('ab'.repeat(16)), false)
  assert.deepEqual(health.metrics?.web.failed, { value: 3, previous: 1 })
  assert.equal(health.metrics?.web.fallback, null)
  assert.equal(health.metrics?.web.daily[0].fallback, null)
  assert.deepEqual(health.metrics?.group.fallback, { value: 2, previous: 5 })
  assert.deepEqual(health.metrics?.alerts.ingestFailures, { value: 4, previous: null })
  assert.deepEqual(health.metrics?.alerts.mentionOpen, { value: 0, previous: null })
  assert.deepEqual(ops.metrics?.runs, { total: 3, published: 1, abnormal: 1 })
  assert.equal(ops.metrics?.reportWindow, 'abnormal')
  assert.deepEqual(ops.metrics?.mail.failed, { value: 3, previous: 1 })
  assert.deepEqual(ops.metrics?.mail.sent, { value: 28, previous: 30 })
  assert.equal(ops.metrics?.quarantine.empty?.kind, 'source-missing')
  assert.equal(normalizeHealthOps(emptyOps).metrics?.reportWindow, 'ok')
  assert.equal(isHealthWire({ ...healthBody, web: { ...healthBody.web, failed: { current: -1, previous: 0 } } }), false)
  assert.equal(isHealthWire({ ...healthBody, section: 'ops' }), false)
  assert.equal(isOpsDetailWire({ ...opsBody, reports: {} }), false)
  assert.equal(isOpsDetailWire({ ...head('ops'), metrics: null, empty: null }), false)
  assert.match(trendCsv(health), /网页,2026-10-23,2,1,/)
  assert.match(reportsCsv(ops), /报告窗口,3,3/)
  assert.equal(trendCsv(health).includes('synthetic'), false)
})

const win = new Window({ url: 'http://127.0.0.1:4319/admin?tab=health&range=7' })
const g = globalThis as typeof globalThis & Record<string, unknown>
const install = (key: string, value: unknown) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }) }
install('window', win)
install('document', win.document)
install('HTMLElement', win.HTMLElement)
install('HTMLAnchorElement', win.HTMLAnchorElement)
install('Element', win.Element)
install('Node', win.Node)
install('DocumentFragment', win.DocumentFragment)
install('MutationObserver', win.MutationObserver)
install('getComputedStyle', win.getComputedStyle.bind(win))
install('requestAnimationFrame', (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0))
install('cancelAnimationFrame', (id: number) => win.clearTimeout(id))
install('IS_REACT_ACT_ENVIRONMENT', true)
Object.defineProperty(win.document, 'visibilityState', { value: 'visible', configurable: true })
win.matchMedia = ((query: string) => ({
  matches: false, media: query, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false },
})) as typeof win.matchMedia

type Mode = 'ok' | 'hang' | 'health-error' | 'empty'
let mode: Mode = 'ok'
const calls: string[] = []
const saved: { name: string; blob: Blob }[] = []
URL.createObjectURL = (blob: Blob) => { saved.push({ name: '', blob }); return 'blob:synthetic' }
URL.revokeObjectURL = () => {}
HTMLAnchorElement.prototype.click = function click() { const last = saved.at(-1); if (last) last.name = this.download }

g.fetch = (async (url: string, init?: RequestInit) => {
  const target = new URL(String(url), 'http://127.0.0.1')
  calls.push(target.pathname + target.search)
  if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
  if (mode === 'hang') return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  })
  const section = target.searchParams.get('section') ?? ''
  if (mode === 'health-error' && section === 'health') return Response.json({ error: '暂时不可用' }, { status: 500 })
  const mini = { section, from: '2026-10-17', to: '2026-10-23', previous: { from: '2026-10-10', to: '2026-10-16' }, asOf: ASOF }
  if (section === 'qa') return Response.json({ ...mini, questions: cmp(128, 110), successRate: cmp(0.912, 0.974), p95Ms: cmp(2400, 2200) })
  if (section === 'users') return Response.json({ ...mini, activeAccounts: { value: 37, previous: 29 } })
  if (section === 'group') return Response.json({ ...mini, answered: cmp(54, 48) })
  if (mode === 'empty') return Response.json(section === 'ops' ? emptyOps : emptyHealth)
  return Response.json(section === 'ops' ? opsBody : healthBody)
}) as typeof fetch

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  cacheDir: mkdtempSync(path.join(tmpdir(), 'admin-health-vite-')),
  optimizeDeps: { include: ['react-day-picker', 'react-day-picker/locale'] },
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
await vite.ssrLoadModule('/src/components/site/RangeCalendar.tsx')
const { HealthTab } = await vite.ssrLoadModule('/src/admin/HealthTab.tsx') as {
  HealthTab: (props: { from: string; to: string; ready: boolean }) => unknown
}
const { DataPage } = await vite.ssrLoadModule('/src/admin/DataPage.tsx') as { DataPage: (props: { now?: Date }) => unknown }
after(() => vite.close())

function button(host: HTMLElement, label: string) {
  const found = [...host.querySelectorAll('button')].find(node => node.textContent === label || node.getAttribute('aria-label') === label)
  assert.ok(found, label)
  return found
}

async function mount(render: () => unknown) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(render()) })
  return {
    host,
    text: () => host.textContent ?? '',
    async click(label: string) { await act(async () => { button(host, label).click() }) },
    async unmount() { await act(async () => { root.unmount() }); host.remove() },
  }
}

const tab = () => createElement(HealthTab, { from: '2026-10-17', to: '2026-10-23', ready: true })

test('a card shows a skeleton while its request is still open', async () => {
  mode = 'hang'
  calls.length = 0
  const view = await mount(tab)
  assert.ok(view.host.querySelector('[data-slot=skeleton]'))
  assert.equal(view.text().includes('环比'), false)
  assert.equal(calls.some(url => url.includes('section=health')), true)
  assert.equal(calls.some(url => url.includes('section=ops')), true)
  await view.unmount()
})

test('health can fail while mail still renders, and retry loads the trend', async () => {
  mode = 'health-error'
  const view = await mount(tab)
  assert.match(view.text(), /服务暂时不可用（HTTP 500）/)
  assert.match(view.text(), /已发送/)
  assert.match(view.text(), /28/)
  assert.equal(view.text().includes('接入失败'), false)
  mode = 'ok'
  await view.click('重试')
  assert.match(view.text(), /接入失败/)
  assert.match(view.text(), /环比 \+200%/)
  await view.unmount()
})

test('a quiet window says 0, and a figure the Worker does not send says the source is missing', async () => {
  mode = 'empty'
  const view = await mount(tab)
  const text = view.text()
  assert.match(text, /这个区间内是 0。/)
  assert.match(text, /数据源还没有写入/)
  assert.equal(text.includes('环比 +'), false)
  assert.equal(text.includes('synthetic-group'), false)
  assert.equal(text.includes('环比 0%'), false)
  await view.unmount()
})

test('a loaded tab exports CSV from the numbers on screen and hides identity fields', async () => {
  mode = 'ok'
  saved.length = 0
  const view = await mount(tab)
  const text = view.text()
  assert.match(text, /需要查看/)
  assert.match(text, /发送失败/)
  assert.match(text, /数据源还没有写入/)
  assert.match(text, /上期没有记录/)
  assert.equal(text.includes('synthetic-group'), false)
  assert.equal(text.includes('not-shown@example.com'), false)
  assert.equal(text.includes('synthetic-user'), false)
  assert.equal(text.includes('ab'.repeat(16)), false)
  await view.click('导出失败、超时和备用切换')
  const file = saved.find(item => item.name.startsWith('health-trend-'))
  assert.ok(file)
  const csv = await file.blob.text()
  assert.match(csv, /网页,2026-10-23,2,1,/)
  assert.equal(csv.includes('synthetic-group'), false)
  await view.unmount()
})

test('the health tab replaces the placeholder and keeps the range in the request', async () => {
  mode = 'ok'
  calls.length = 0
  win.happyDOM.setURL('http://127.0.0.1:4319/admin?tab=health&range=7')
  const view = await mount(() => createElement(DataPage, { now: new Date(ASOF) }))
  assert.match(view.text(), /失败、超时和备用切换/)
  assert.equal(view.text().includes('这个标签的卡片随后接上'), false)
  assert.equal(calls.some(url => url === '/api/admin/metrics?section=health&from=2026-10-17&to=2026-10-23'), true)
  assert.equal(calls.some(url => url.includes('section=ops')), true)
  await view.click('概览')
  assert.match(view.text(), /128/)
  await view.click('系统健康')
  assert.match(view.text(), /报告窗口/)
  await view.unmount()
})
