/** Admin「问答」pace charts and the slow-day note (#1332). Synthetic wire bodies only. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { attentionItems, isQaWire, normalizeQa } from '../src/admin/metrics-client.ts'

const win = new Window({ url: 'http://127.0.0.1:4319/admin?tab=qa&range=7' })
const install = (key: string, value: unknown) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }) }
install('window', win)
install('document', win.document)
install('location', win.location)
install('history', win.history)
install('HTMLElement', win.HTMLElement)
install('Element', win.Element)
install('Node', win.Node)
install('DocumentFragment', win.DocumentFragment)
install('MutationObserver', win.MutationObserver)
install('getComputedStyle', win.getComputedStyle.bind(win))
install('requestAnimationFrame', (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0))
install('cancelAnimationFrame', (id: number) => win.clearTimeout(id))
install('IS_REACT_ACT_ENVIRONMENT', true)
const anchorClick = win.HTMLAnchorElement.prototype.click
win.HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
  if (this.hasAttribute('download')) return
  return anchorClick.call(this)
}
win.matchMedia = ((query: string) => ({
  matches: query.includes('min-width: 1024px'), media: query, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false },
})) as typeof win.matchMedia

const cmp = (current: number | null, previous: number | null) => ({ current, previous, ratio: null })
const day = (d: string, turns: number, p50: number | null, p90: number | null, over: number, tools: number | null, out: number | null) =>
  ({ day: d, turns, p50Ms: p50, p90Ms: p90, over30s: over, avgToolCalls: tools, avgOutputTokens: out })
const pace = [
  day('2026-10-27', 32, 11_900, 27_900, 3, 2.3, 1303),
  day('2026-10-28', 15, 13_000, 26_400, 1, 1.9, 1360),
  day('2026-10-29', 30, 13_100, 40_000, 8, 3.2, 2038),
]
const alertFired = { fired: true, thresholdMs: 25_000, days: 2, lastDay: '2026-10-29' }
const wireQa = {
  section: 'qa', from: '2026-10-27', to: '2026-10-29', previous: { from: '2026-10-24', to: '2026-10-26' }, asOf: '2026-10-30T02:40:00.000Z',
  questions: cmp(77, 70), successRate: cmp(0.95, 0.97), p95Ms: cmp(40_000, 20_000), p50Ms: cmp(13_000, 9_000),
  pace, paceAlert: alertFired,
}

test('the qa wire accepts the pace fields, rejects bad ones, and still accepts an older body without them', () => {
  assert.equal(isQaWire(wireQa), true)
  const { pace: _p, paceAlert: _a, ...old } = wireQa
  assert.equal(isQaWire(old), true)
  assert.equal(isQaWire({ ...wireQa, pace: [{ ...pace[0], day: 'x' }] }), false)
  assert.equal(isQaWire({ ...wireQa, pace: [{ ...pace[0], p90Ms: '1' }] }), false)
  assert.equal(isQaWire({ ...wireQa, paceAlert: { fired: 'yes' } }), false)
  const body = normalizeQa(wireQa as never)
  assert.deepEqual(body.pace, pace)
  assert.deepEqual(body.paceAlert, alertFired)
  assert.equal(normalizeQa(old as never).pace, undefined)
})

test('the attention list gets one pace line only when the alert fired', () => {
  const fired = attentionItems({ paceAlert: alertFired }).find(item => item.id === 'pace')
  assert.equal(fired?.text, '网页问夹夹 90% 耗时连续 2 天超过 25 秒（最近一次到 2026-10-29）。')
  assert.equal(attentionItems({ paceAlert: { ...alertFired, fired: false } }).some(item => item.id === 'pace'), false)
  assert.equal(attentionItems({}).some(item => item.id === 'pace'), false)
})

let body: unknown = wireQa
const blobs: Blob[] = []
URL.createObjectURL = ((blob: Blob) => { blobs.push(blob); return 'blob:pace' }) as typeof URL.createObjectURL
URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL
install('fetch', (async (url: string) => {
  const target = String(url)
  if (target.includes('/api/admin/metrics')) return Response.json(body)
  return Response.json({ error: 'not found' }, { status: 404 })
}) as typeof fetch)

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { QaTab } = await vite.ssrLoadModule('/src/admin/metrics/QaTab.tsx') as { QaTab: (props: { from: string; to: string; ready: boolean }) => unknown }
after(() => vite.close())

async function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(QaTab as never, { from: '2026-10-27', to: '2026-10-29', ready: true })) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  return { host, async unmount() { await act(async () => { root.unmount() }); host.remove() } }
}

test('the tab draws the three per-day charts with the slow-day note and a CSV per chart', async () => {
  body = wireQa
  const view = await mount()
  try {
    const text = view.host.textContent ?? ''
    for (const id of ['pace-time', 'pace-tools', 'pace-output']) assert.ok(view.host.querySelector(`[data-metric="${id}"]`), id)
    assert.equal(view.host.querySelectorAll('[data-testid="pace-time-rows"] li').length, 3)
    assert.match(text, /网页问夹夹 90% 耗时连续 2 天超过 25 秒（最近一次到 2026-10-29）/)
    assert.match(text, /10-29/)
    assert.match(text, /13\.1 秒 \/ 40 秒，8 轮超 30 秒/)
    assert.match(text, /3\.2/)
    assert.match(text, /2,038 token/)
    blobs.length = 0
    const button = view.host.querySelector('[data-metric="pace-time"] button')
    assert.ok(button instanceof win.HTMLElement)
    await act(async () => { button.click() })
    const csv = await blobs[0].text()
    assert.match(csv, /日期,成功回答,中位毫秒,90% 毫秒,超过 30 秒/)
    assert.match(csv, /2026-10-29,30,13100,40000,8/)
  } finally { await view.unmount() }
})

test('no alert note when it did not fire; an old Worker without pace says so instead of drawing empty charts', async () => {
  body = { ...wireQa, paceAlert: { ...alertFired, fired: false } }
  let view = await mount()
  try { assert.equal(view.host.querySelector('[data-testid="pace-alert"]'), null) } finally { await view.unmount() }
  const { pace: _p, paceAlert: _a, ...old } = wireQa
  body = old
  view = await mount()
  try {
    assert.match(view.host.textContent ?? '', /还没有按天的耗时/)
    assert.equal(view.host.querySelector('[data-testid="pace-time-rows"]'), null)
  } finally { await view.unmount() }
})
