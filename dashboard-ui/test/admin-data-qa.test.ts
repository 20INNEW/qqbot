/** Admin「问答」tab (#1093): D1 counts, snapshot placeholders, redacted questions, CSV. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { toCsv } from '../src/admin/metrics-client.ts'
import {
  parseQaSnapshot, presentQuestions, qaSuccessPoints, readQaDetail, type QaMetrics,
} from '../src/admin/metrics/qa-metrics.ts'

const page = readFileSync(new URL('../src/admin/DataPage.tsx', import.meta.url), 'utf8')
const EMAIL = 'admin@example.com'
const DIGITS = '12345678'

test('the问答 tab is mounted from the data page, not left as a placeholder', () => {
  assert.equal(page.includes("selection.tab === 'qa'"), true)
  assert.equal(page.includes('<QaTab'), true)
})

function envelope(metrics: QaMetrics['metrics'], empty: QaMetrics['empty'] = null): QaMetrics {
  return {
    section: 'qa', from: '2026-10-17', to: '2026-10-23', previousFrom: '2026-10-10', previousTo: '2026-10-16',
    asOf: '2026-10-23T02:40:00.000Z', empty, metrics,
  }
}

const cmp = (current: number | null, previous: number | null) => ({ current, previous, ratio: null })
/** What GET /api/admin/metrics really sends for qa (#1215): flat, `previous: {from, to}`, rates as fractions. */
const wireQa = {
  section: 'qa', from: '2026-10-17', to: '2026-10-23', previous: { from: '2026-10-10', to: '2026-10-16' }, asOf: '2026-10-23T02:40:00.000Z',
  questions: cmp(128, 110), successRate: cmp(0.912, 0.974), p95Ms: cmp(2400, 2200), p50Ms: cmp(2800, 3200), missedShare: cmp(0.125, 0.1), rateLimited: cmp(null, null),
  status: { ok: cmp(114, 100), failed: cmp(6, 4), timeout: cmp(3, 2), aborted: cmp(2, 2) },
}

const overviewMetrics = {
  questions: { value: 128, previous: 110 },
  successRate: { value: 91.2, previous: 97.4 },
  p95Ms: { value: 2400, previous: 2200 },
  p50Ms: { value: 2800, previous: 3200 },
  rateLimited: { value: 3, previous: 2 },
  outcomes: {
    ok: { value: 114, previous: 100 }, failed: { value: 6, previous: 4 },
    timeout: { value: 3, previous: 2 }, aborted: { value: 2, previous: 2 },
  },
  retrievedZero: { value: 16, previous: 11 },
  retrievedZeroRate: { value: 12.5, previous: 10 },
  tiers: { guest: { value: 50, previous: 48 }, email: { value: 45, previous: 40 }, member: { value: 33, previous: 22 } },
}

test('success rate excludes 429, and an address field is refused', () => {
  assert.equal(qaSuccessPoints({ ok: 114, failed: 6, timeout: 3, aborted: 2 }), 91.2)
  assert.equal(qaSuccessPoints({ ok: 151, failed: 9, timeout: 7, aborted: 4 }), 88.3)
  assert.notEqual(qaSuccessPoints({ ok: 151, failed: 9, timeout: 7, aborted: 4 }), Math.round((151 / 186) * 1000) / 10)
  const detail = readQaDetail(envelope(overviewMetrics))
  assert.equal(detail?.rateLimited?.value, 3)
  assert.equal(detail?.tiers?.email.value, 45)
  assert.equal(readQaDetail(envelope({ ...overviewMetrics, email: EMAIL } as never)), null)
})

test('daily snapshot medians are not averaged, and questions are redacted before display or CSV', () => {
  const oneDay = parseQaSnapshot({
    days: [{ day: '2026-10-22', ask_first_token_ms_median: 900, json: { votes: { up: 1, down: 0 }, topQuestions: [{ q: `写信到 ${EMAIL}`, count: 2 }] } }],
  })
  assert.ok(oneDay && oneDay.available)
  assert.equal(oneDay.firstTokenP50Ms, 900)
  const twoDays = parseQaSnapshot({
    days: [
      { day: '2026-10-21', ask_first_token_ms_median: 800, json: { votes: { up: 1, down: 2 }, notUsefulReasons: { 不准确: 2 } } },
      { day: '2026-10-22', ask_first_token_ms_median: 1200, json: { votes: { up: 3, down: 1 }, notUsefulReasons: { 不准确: 1 } } },
    ],
  })
  assert.ok(twoDays && twoDays.available)
  assert.equal(twoDays.firstTokenP50Ms, null)
  assert.equal(twoDays.votes.up, 4)
  assert.equal(twoDays.notUseful.inaccurate, 3)
  const shown = presentQuestions([
    { text: `请写到 ${EMAIL} 或 ${DIGITS}`, count: 3 },
    { text: '@@@@@', count: 1 },
    { text: '合成：检索不到时应该回答不知道吗？', count: 2 },
  ])
  assert.deepEqual(shown.shown.map(row => row.text), ['请写到 [已隐藏] 或 [已隐藏]', '合成：检索不到时应该回答不知道吗？'])
  assert.equal(shown.hidden, 1)
  const csv = toCsv(['问题', '次数'], shown.shown.map(row => [row.text, row.count]))
  assert.equal(csv.startsWith('\uFEFF'), true)
  assert.equal(csv.includes(EMAIL), false)
  assert.equal(csv.includes(DIGITS), false)
  assert.match(csv, /\[已隐藏\]/)
})

test('nightly snapshot items supply the first-token median and questions stored as term', () => {
  const one = parseQaSnapshot({
    timeZone: 'Australia/Melbourne', from: '2026-10-23', to: '2026-10-23', asOf: '2026-10-23',
    items: [{
      day: '2026-10-23', ask_first_token_ms_median: 800,
      json: { topQuestions: [{ term: 'agent 从哪开始', count: 3 }] },
    }],
  })
  assert.ok(one && one.available)
  assert.equal(one.firstTokenP50Ms, 800)
  assert.deepEqual(one.topQuestions, [{ text: 'agent 从哪开始', count: 3 }])
  assert.equal(one.cited.successes, 0)
  assert.equal(one.votes.up, 0)
  assert.equal(one.missedQuestions.length, 0)
})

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

type Mode = 'ok' | 'snapshot-bad' | 'snapshot-missing' | 'metrics-error' | 'leak'
let mode: Mode = 'ok'
const calls: string[] = []
const blobs: Blob[] = []
URL.createObjectURL = ((blob: Blob) => { blobs.push(blob); return 'blob:qa' }) as typeof URL.createObjectURL
URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL

install('fetch', (async (url: string) => {
  const target = String(url)
  calls.push(target)
  if (target.includes('/api/admin/metrics')) {
    if (mode === 'metrics-error') return Response.json({ error: '统计暂不可用' }, { status: 500 })
    return Response.json(wireQa)
  }
  if (target.includes('/api/admin/analytics-snapshot')) {
    if (mode === 'snapshot-missing') return Response.json({ error: 'not found' }, { status: 404 })
    if (mode === 'snapshot-bad') return Response.json({ available: true, from: '2026-10-17' })
    if (mode === 'leak') return Response.json({
      available: true, from: '2026-10-17', to: '2026-10-23', asOf: '2026-10-22', firstTokenP50Ms: 1100,
      cited: { withSources: 1, successes: 2 }, votes: { up: 1, down: 1 },
      notUseful: { inaccurate: 1, offTarget: 0, slow: 0, other: 0 },
      topQuestions: [{ text: `请写到 ${EMAIL} 或 ${DIGITS}`, count: 3 }, { text: '合成：检索不到时应该回答不知道吗？', count: 2 }],
      missedQuestions: [{ text: '合成：知识库里没有的报错码该怎么补？', count: 1 }],
    })
    return Response.json({
      available: true, from: '2026-10-17', to: '2026-10-23', asOf: '2026-10-22', firstTokenP50Ms: 1100,
      cited: { withSources: 97, successes: 151 }, votes: { up: 28, down: 6 },
      notUseful: { inaccurate: 2, offTarget: 3, slow: 1, other: 0 },
      topQuestions: [{ text: '合成：一个流程要不要拆成多个 agent？', count: 14 }],
      missedQuestions: [{ text: '合成：知识库里没有的报错码该怎么补？', count: 4 }],
    })
  }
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
const { DataPage } = await vite.ssrLoadModule('/src/admin/DataPage.tsx') as { DataPage: () => unknown }
after(() => vite.close())

async function mount(node: unknown) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(node as never, node === QaTab ? { from: '2026-10-17', to: '2026-10-23', ready: true } : {})) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  return {
    host,
    text: () => host.textContent ?? '',
    async click(selector: string) {
      const button = host.querySelector(selector)
      assert.ok(button instanceof win.HTMLElement, selector)
      await act(async () => { button.click() })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    },
    async unmount() { await act(async () => { root.unmount() }); host.remove() },
  }
}

test('a loaded tab shows counts, the 429 beside the success rate, and only redacted questions', async () => {
  mode = 'leak'
  const view = await mount(QaTab)
  try {
    const text = view.text()
    assert.match(text, /128/)
    assert.match(text, /91\.2%/)
    assert.match(text, /429 另计 —，不算失败/)
    assert.match(text, /1\.1 秒/)
    assert.match(text, /50%/)
    assert.match(text, /访客/)
    assert.match(text, /邮箱用户/)
    assert.match(text, /群友/)
    assert.match(text, /合成：检索不到时应该回答不知道吗？/)
    assert.match(text, /\[已隐藏\]/)
    assert.equal(text.includes(EMAIL), false)
    assert.equal(text.includes(DIGITS), false)
    assert.equal(text.includes('另有'), false)
    blobs.length = 0
    await view.click('[data-metric="top-questions"] button')
    assert.equal(blobs.length, 1)
    const csv = await blobs[0].text()
    assert.equal(csv.includes(EMAIL), false)
    assert.equal(csv.includes(DIGITS), false)
    assert.match(csv, /\[已隐藏\]/)
  } finally {
    await view.unmount()
  }
})

test('a missing snapshot leaves the metrics and says the source is not written yet', async () => {
  mode = 'snapshot-missing'
  const missing = await mount(QaTab)
  try {
    const text = missing.text()
    assert.match(text, /128/)
    assert.match(text, /数据源还没有写入（#1092）。/)
  } finally {
    await missing.unmount()
  }
})

test('a snapshot missing required fields is reported once, not on every snapshot card', async () => {
  mode = 'snapshot-bad'
  const view = await mount(QaTab)
  try {
    assert.match(view.text(), /128/)
    const alerts = view.host.querySelectorAll('[role="alert"]')
    assert.equal(alerts.length, 1)
    const message = alerts[0].textContent?.replace('重试', '') ?? ''
    assert.ok(message.length > 0)
    assert.equal(view.text().split(message).length - 1, 1)
    assert.equal(view.host.querySelectorAll('[data-metric="up"] button, [data-metric="down"] button').length, 0)
    calls.length = 0
    await view.click('[role="alert"] button')
    assert.ok(calls.some(url => url.includes('analytics-snapshot')))
  } finally {
    await view.unmount()
  }
})

test('a failed metrics read can be retried on its own card', async () => {
  mode = 'metrics-error'
  calls.length = 0
  const view = await mount(QaTab)
  try {
    assert.match(view.text(), /重试/)
    assert.equal(view.text().includes('128'), false)
    const before = calls.length
    await view.click('[data-metric="questions"] button')
    assert.ok(calls.length > before)
  } finally {
    await view.unmount()
  }
})

test('the data page keeps the问答 tab and the range in the URL', async () => {
  mode = 'ok'
  win.location.href = 'http://127.0.0.1:4319/admin?tab=qa&range=7'
  const view = await mount(DataPage)
  try {
    const selected = view.host.querySelector('[aria-selected="true"]')
    assert.equal(selected?.textContent, '问答')
    assert.match(view.text(), /91\.2%/)
    assert.match(view.text(), /64\.2%/)
    await view.click('button[aria-pressed="false"]')
    assert.match(window.location.search, /range=today/)
    assert.match(window.location.search, /tab=qa/)
  } finally {
    await view.unmount()
  }
})
