/** Admin 数据 skeleton (#1091): Melbourne dates, URL tabs and range, card states, CSV. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { addCalendarDays, formatMelbourne, melbourneClock, melbourneDay, melbourneOffsetMinutes, presetRange } from '../src/admin/melbourne-time.ts'
import {
  adminSearchForTab, attentionItems, attentionNoData, comparisonCell, deltaText, emptyCopy, isQaMetrics, metricsPath, readSelection, selectionBounds, toCsv, writeSelection,
} from '../src/admin/metrics-client.ts'

const NOW = new Date('2026-10-23T02:40:00.000Z')
const ASOF = '2026-10-23T02:40:00.000Z'
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

test('Melbourne formatting follows the civil clock across both offset changes', () => {
  // Spring forward, 2026-10-04 02:00 AEST becomes 03:00 AEDT. 02:30 does not exist.
  assert.equal(formatMelbourne(new Date('2026-10-03T15:30:00.000Z')), '2026-10-04 01:30')
  assert.equal(melbourneOffsetMinutes(new Date('2026-10-03T15:30:00.000Z')), 600)
  assert.equal(formatMelbourne(new Date('2026-10-03T16:00:00.000Z')), '2026-10-04 03:00')
  assert.equal(melbourneOffsetMinutes(new Date('2026-10-03T16:00:00.000Z')), 660)
  assert.equal(melbourneClock(new Date('2026-10-03T15:59:00.000Z')), '01:59')
  // Autumn changeover, 2026-04-05: 02:30 happens twice, an hour apart.
  assert.equal(formatMelbourne(new Date('2026-04-04T15:30:00.000Z')), '2026-04-05 02:30')
  assert.equal(melbourneOffsetMinutes(new Date('2026-04-04T15:30:00.000Z')), 660)
  assert.equal(formatMelbourne(new Date('2026-04-04T16:30:00.000Z')), '2026-04-05 02:30')
  assert.equal(melbourneOffsetMinutes(new Date('2026-04-04T16:30:00.000Z')), 600)
  assert.equal(formatMelbourne(new Date('2026-04-04T14:30:00.000Z')), '2026-04-05 01:30')
  assert.equal(formatMelbourne(new Date('2026-04-04T17:30:00.000Z')), '2026-04-05 03:30')
  // The calendar day flips at Melbourne midnight, which on the spring-forward day is still +10.
  assert.equal(melbourneDay(new Date('2026-10-03T13:59:00.000Z')), '2026-10-03')
  assert.equal(melbourneDay(new Date('2026-10-03T14:00:00.000Z')), '2026-10-04')
  assert.equal(melbourneDay(new Date('2026-04-04T12:59:00.000Z')), '2026-04-04')
  assert.equal(melbourneDay(new Date('2026-04-04T13:00:00.000Z')), '2026-04-05')
})

test('preset ranges are inclusive Melbourne dates, including a changeover day', () => {
  assert.deepEqual(presetRange('today', NOW), { from: '2026-10-23', to: '2026-10-23' })
  assert.deepEqual(presetRange('7', NOW), { from: '2026-10-17', to: '2026-10-23' })
  assert.deepEqual(presetRange('30', NOW), { from: '2026-09-24', to: '2026-10-23' })
  assert.equal(presetRange('90', NOW).from, addCalendarDays('2026-10-23', -89))
  assert.deepEqual(presetRange('today', new Date('2026-10-03T15:30:00.000Z')), { from: '2026-10-04', to: '2026-10-04' })
  assert.deepEqual(presetRange('7', new Date('2026-04-04T16:30:00.000Z')), { from: '2026-03-30', to: '2026-04-05' })
})

test('the address keeps the tab and the range, and drops them off the data page', () => {
  assert.deepEqual(readSelection('?tab=qa&range=30'), { tab: 'qa', range: '30', from: '', to: '' })
  assert.deepEqual(readSelection('?tab=nope&range=nope'), { tab: 'overview', range: '7', from: '', to: '' })
  assert.deepEqual(readSelection('?tab=overview&range=custom&from=2026-10-01&to=2026-10-03'), { tab: 'overview', range: 'custom', from: '2026-10-01', to: '2026-10-03' })
  assert.deepEqual(readSelection('?range=custom&from=2026-10-03&to=2026-10-01'), { tab: 'overview', range: 'custom', from: '', to: '' })
  assert.deepEqual(selectionBounds({ tab: 'overview', range: 'custom', from: '2026-10-01', to: '2026-10-03' }, NOW), { from: '2026-10-01', to: '2026-10-03', ready: true })
  assert.equal(selectionBounds({ tab: 'overview', range: 'custom', from: '', to: '' }, NOW).ready, false)
  assert.equal(writeSelection('', { tab: 'users', range: '90', from: '', to: '' }), '?tab=users&range=90')
  assert.equal(writeSelection('?tab=overview&range=custom&from=2026-10-01&to=2026-10-03', { tab: 'overview', range: '7', from: '', to: '' }), '?tab=overview&range=7')
  assert.equal(adminSearchForTab('data', ''), '?tab=overview&range=7')
  assert.equal(adminSearchForTab('models', '?tab=qa&range=7&from=2026-10-01'), '?section=models')
  assert.equal(metricsPath('qa', '2026-10-17', '2026-10-23'), '/api/admin/metrics?section=qa&from=2026-10-17&to=2026-10-23')
})

test('attention rules use a drop past 5 points and a P95 rise of 50%', () => {
  const rate = (value: number, previous: number) => ({ value, previous })
  assert.deepEqual(attentionItems({ successRate: rate(90, 95), p95Ms: rate(1499, 1000), reportWindow: 'ok', crawler5xx: 0, feedbackBacklog: 0 }), [])
  const fired = attentionItems({ successRate: rate(89.9, 95), p95Ms: rate(1500, 1000), reportWindow: 'abnormal', crawler5xx: 2, feedbackBacklog: 4 })
  assert.deepEqual(fired.map(item => item.id), ['success-rate', 'p95', 'report', 'crawler', 'feedback'])
  assert.match(fired[0].text, /5\.1 个百分点/)
  assert.equal(attentionItems({ successRate: null, p95Ms: { value: null, previous: 10 }, crawler5xx: null, feedbackBacklog: null }).length, 0)
  assert.equal(deltaText({ value: 128, previous: 110 }, 'count'), '+16.4%')
  assert.equal(deltaText({ value: 91.2, previous: 97.4 }, 'points'), '-6.2 个百分点')
  assert.equal(deltaText({ value: 3, previous: null }, 'count'), '上期没有记录')
})

test('rules without a number say 暂无数据 instead of passing', () => {
  const ids = (input: Parameters<typeof attentionNoData>[0]) => attentionNoData(input).map(item => item.id)
  assert.deepEqual(ids({ successRate: { value: 90, previous: 95 }, p95Ms: { value: 1, previous: 1 }, reportWindow: 'ok', crawler5xx: 0, feedbackBacklog: 0 }), [])
  assert.deepEqual(ids({ reportWindow: null, crawler5xx: null, feedbackBacklog: undefined, successRate: { value: 90, previous: 95 }, p95Ms: { value: 1, previous: 1 } }), ['reportWindow', 'crawler5xx', 'feedbackBacklog'])
  assert.equal(attentionNoData({ crawler5xx: null }).find(item => item.id === 'crawler5xx')?.text, '爬虫 5xx：暂无数据')
  assert.equal(attentionNoData({ crawler5xx: null }).some(item => item.text.includes('没有触发')), false)
})

test('a rate shows % on both sides of the comparison, and a count does not', () => {
  assert.equal(comparisonCell(91.2, 'points', 'current'), '91.2%')
  assert.equal(comparisonCell(97.4, 'points', 'previous'), '97.4%')
  // #1240: an empty rate is a bare dash, not 「—%」.
  assert.equal(comparisonCell(null, 'points', 'current'), '—')
  assert.equal(comparisonCell(null, 'points', 'previous'), '—')
  assert.equal(comparisonCell(128, 'count', 'current'), '128')
  assert.equal(comparisonCell(110, 'count', 'previous'), '110')
  assert.equal(comparisonCell(null, 'count', 'current'), '—')
  assert.equal(comparisonCell(null, 'count', 'previous'), '—')
  assert.equal(comparisonCell(1200, 'count', 'previous'), '1200')
})

test('empty copy has three wordings, and CSV escapes commas without taking a free-text label', () => {
  assert.equal(emptyCopy({ kind: 'zero', since: null, issue: null }), '这个区间内是 0。')
  assert.equal(emptyCopy({ kind: 'before-recording', since: '2026-09-08', issue: null }), '功能上线前没有记录，2026-09-08 起才开始记。')
  assert.equal(emptyCopy({ kind: 'before-recording', since: null, issue: null }), '功能上线前没有记录。')
  assert.equal(emptyCopy({ kind: 'source-missing', since: null, issue: '887' }), '数据源还没有写入（#887）。')
  assert.equal(emptyCopy({ kind: 'source-missing', since: null, issue: null }), '数据源还没有写入。')
  const csv = toCsv(['指标', '说明'], [['提问', 'a,b'], ['成功率', 'say "hi"']])
  assert.equal(csv.charCodeAt(0), 0xfeff)
  assert.equal(csv.slice(1), '指标,说明\r\n提问,"a,b"\r\n成功率,"say ""hi"""')
  const ok = {
    section: 'qa', from: '2026-10-17', to: '2026-10-23', previousFrom: '2026-10-10', previousTo: '2026-10-16', asOf: ASOF, empty: null,
    metrics: { questions: { value: 1, previous: 0 }, successRate: { value: 100, previous: 100 }, p95Ms: { value: 10, previous: 10 } },
    note: 'ignored',
  }
  assert.equal(isQaMetrics(ok), true)
  assert.equal(isQaMetrics({ ...ok, empty: { kind: 'source-missing', since: null, issue: 'user@example.com' } }), false)
  assert.equal(isQaMetrics({ ...ok, metrics: { ...ok.metrics, questions: { value: '1', previous: 0 } } }), false)
  assert.equal(isQaMetrics({ ...ok, metrics: null, empty: null }), false)
})

test('the data page is an admin nav item and does not keep the discussion chrome', () => {
  const app = read('../src/AdminApp.tsx')
  const nav = app.slice(app.indexOf("...(admin ? ["), app.indexOf('] : [])'))
  assert.match(nav, /\['data', '数据', ChartLine\]/)
  assert.match(nav, /\['review', '公开审核'.*\['models', '模型', Cpu\].*\['settings', '账号设置'/)
  assert.equal(app.includes("tab === 'data' ? <DataPage />"), true)
  assert.equal(app.includes("tab !== 'models' && tab !== 'data'"), true)
  assert.match(read('../src/app.css'), /\.data-kpis \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(read('../src/app.css'), /\.data-tabs \{[^}]*overflow-x: auto/)
  assert.match(read('../src/app.css'), /\.data-col-secondary \{ display: none; \}/)
  assert.match(read('../src/components/site/DateRangePicker.tsx'), /melbourne: '按墨尔本时间自然日'/)
  assert.match(read('../src/admin/DataPage.tsx'), /calendar="melbourne"/)
})

const win = new Window({ url: 'http://127.0.0.1:4319/admin?tab=overview&range=7' })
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

type Mode = 'ok' | 'group-down' | 'qa-bad'
let mode: Mode = 'ok'
const calls: string[] = []
const saved: { name: string; blob: Blob }[] = []
URL.createObjectURL = (blob: Blob) => { saved.push({ name: '', blob }); return 'blob:synthetic' }
URL.revokeObjectURL = () => {}
HTMLAnchorElement.prototype.click = function click() { const last = saved.at(-1); if (last) last.name = this.download }

const day = /^\d{4}-\d{2}-\d{2}$/
const cmp = (current: number | null, previous: number | null) => ({ current, previous, ratio: null })
/** The flat body GET /api/admin/metrics sends (#1215): `previous: {from, to}`, per-metric `{ current, previous }`, rates as fractions. */
function wire(section: string, fields: Record<string, unknown>) {
  const params = new URL(calls.at(-1) ?? '', 'http://127.0.0.1').searchParams
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  assert.equal(day.test(from) && day.test(to), true)
  return { section, from, to, previous: { from: '2026-10-10', to: '2026-10-16' }, asOf: ASOF, ...fields }
}
const okBody = (section: string) => {
  if (section === 'qa') return wire(section, { questions: cmp(128, 110), successRate: cmp(0.912, 0.974), p95Ms: cmp(2400, 2200) })
  if (section === 'users') return wire(section, { activeAccounts: { value: 37, previous: 29 } })
  if (section === 'group') return wire(section, { answered: cmp(54, 48) })
  return wire(section, {})
}
g.fetch = (async (url: string) => {
  const target = new URL(String(url), 'http://127.0.0.1')
  calls.push(target.pathname + target.search)
  const section = target.searchParams.get('section') ?? ''
  if (mode === 'group-down' && section === 'group') return Response.json({ error: 'nope' }, { status: 500 })
  if (mode === 'qa-bad' && section === 'qa') return Response.json({ section: 'qa' })
  return Response.json(okBody(section))
}) as typeof fetch

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  // A private cache: the suite starts other Vite servers, and a shared dep
  // optimizer rewrites react-day-picker out from under this page's import.
  cacheDir: mkdtempSync(path.join(tmpdir(), 'admin-data-vite-')),
  optimizeDeps: { include: ['react-day-picker', 'react-day-picker/locale'] },
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
await vite.ssrLoadModule('/src/components/site/RangeCalendar.tsx')
const { DataPage } = await vite.ssrLoadModule('/src/admin/DataPage.tsx') as { DataPage: (props: { now?: Date }) => unknown }
const { MetricCard } = await vite.ssrLoadModule('/src/admin/MetricCard.tsx') as { MetricCard: (props: Record<string, unknown>) => unknown }
after(() => vite.close())

function button(host: HTMLElement, label: string) {
  const found = [...host.querySelectorAll('button')].find(node => node.textContent === label || node.getAttribute('aria-label') === label)
  assert.ok(found, label)
  return found
}

async function mount(href = 'http://127.0.0.1:4319/admin?tab=overview&range=7') {
  win.happyDOM.setURL(href)
  calls.length = 0
  saved.length = 0
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(DataPage, { now: NOW })) })
  return {
    host,
    async click(label: string) { await act(async () => { button(host, label).click() }) },
    async unmount() { await act(async () => { root.unmount() }); host.remove() },
  }
}

test('tabs and the range stay in the URL, and a card exports the counts it already has', async () => {
  mode = 'ok'
  const view = await mount()
  try {
    const text = () => view.host.textContent ?? ''
    assert.match(text(), /墨尔本时间 2026-10-23 13:40/)
    assert.match(text(), /数据截至 2026-10-23 13:40/)
    assert.match(text(), /128/)
    assert.match(text(), /91\.2%/)
    // #1120: the previous success rate includes `%`, matching this period. Count rows stay plain numbers.
    const rate = [...view.host.querySelectorAll('tr')].find(tr => tr.cells[0]?.textContent === '成功率')
    assert.equal(rate?.cells[1]?.textContent, '91.2%')
    assert.equal(rate?.cells[1]?.classList.contains('data-num'), true)
    assert.equal(rate?.cells[2]?.textContent, '97.4%')
    assert.equal(rate?.cells[2]?.classList.contains('data-num'), true)
    assert.equal(rate?.cells[3]?.classList.contains('data-num'), true)
    const questions = [...view.host.querySelectorAll('tr')].find(tr => tr.cells[0]?.textContent === '提问')
    assert.equal(questions?.cells[1]?.textContent, '128')
    assert.equal(questions?.cells[2]?.textContent, '110')
    // #1120: 「墨尔本时间」is its own unbreakable word. The stamp around it still wraps, so 390 does not overflow.
    const kept = [...view.host.querySelectorAll('.whitespace-nowrap')].filter(el => el.textContent === '墨尔本时间')
    assert.ok(kept.length >= 5, `expected the intro and each card to keep 墨尔本时间 whole, got ${kept.length}`)
    for (const el of kept) {
      const parent = el.parentElement
      assert.equal(parent?.classList.contains('whitespace-nowrap'), false)
      assert.ok((parent?.textContent ?? '').includes('2026-10-23 13:40'))
      assert.ok((parent?.textContent?.length ?? 0) > '墨尔本时间'.length)
    }
    assert.match(text(), /成功率比上一个等长区间低了 6\.2 个百分点/)
    assert.match(text(), /占位 · 网站行为数据等快照接入后再显示/)
    assert.equal(calls.filter(url => url.startsWith('/api/admin/metrics?section=qa')).length, 1)
    assert.match(calls.find(url => url.includes('section=qa')) ?? '', /from=2026-10-17&to=2026-10-23/)
    await view.click('流量与爬虫')
    assert.match(win.location.search, /tab=traffic/)
    assert.match(text(), /来源构成/)
    await view.click('概览')
    await view.click('导出提问')
    const file = saved.at(-1)
    assert.equal(file?.name, '提问-2026-10-17-2026-10-23.csv')
    // Blob#text decodes UTF-8 and strips the BOM that toCsv writes.
    assert.equal(await file?.blob.text(), `指标,本期,上期,区间起,区间止,数据截至\r\n提问,128,110,2026-10-17,2026-10-23,${ASOF}`)
    await view.click('30 天')
    assert.match(win.location.search, /range=30/)
    const users = calls.filter(url => url.includes('section=users'))
    assert.match(users[users.length - 1] ?? '', /from=2026-09-24&to=2026-10-23/)
    await view.click('自定义')
    assert.match(win.location.search, /range=custom/)
    assert.equal(win.location.search.includes('from='), false)
    assert.match(text(), /先选择起止日期/)
  } finally { await view.unmount() }
})

test('an ops section with no data says 暂无数据 for its rules and the table shows no —%', async () => {
  mode = 'ok'
  const view = await mount()
  try {
    const text = view.host.textContent ?? ''
    assert.match(text, /报告窗口异常：暂无数据/)
    assert.match(text, /爬虫 5xx：暂无数据/)
    assert.match(text, /反馈积压：暂无数据/)
    assert.equal(text.includes('没有触发'), false)
    assert.equal(text.includes('—%'), false)
  } finally { await view.unmount() }
})

test('a body missing required fields is reported once for the page, not on each card', async () => {
  mode = 'qa-bad'
  const view = await mount()
  try {
    const text = view.host.textContent ?? ''
    const alerts = view.host.querySelectorAll('[role="alert"]')
    assert.equal(alerts.length, 1)
    const message = alerts[0].textContent?.replace('重试', '') ?? ''
    assert.ok(message.length > 0)
    assert.equal(text.split(message).length - 1, 1)
    // The other sections still load.
    assert.match(text, /45|54/)
    const before = calls.filter(url => url.includes('section=qa')).length
    await view.click('重试')
    assert.equal(calls.filter(url => url.includes('section=qa')).length, before + 1)
  } finally { await view.unmount() }
})

test('a failed card retries without the others', async () => {
  mode = 'group-down'
  const failed = await mount()
  try {
    assert.match(failed.host.textContent ?? '', /服务暂时不可用（HTTP 500）/)
    assert.match(failed.host.textContent ?? '', /128/)
    const before = calls.filter(url => url.includes('section=group')).length
    const qaBefore = calls.filter(url => url.includes('section=qa')).length
    await failed.click('重试')
    assert.equal(calls.filter(url => url.includes('section=group')).length, before + 1)
    assert.equal(calls.filter(url => url.includes('section=qa')).length, qaBefore)
    mode = 'ok'
    await failed.click('重试')
    assert.match(failed.host.textContent ?? '', /54/)
  } finally { await failed.unmount() }
})

test('a card shows a skeleton, an error with retry, and the Melbourne stamp on a changeover day', async () => {
  let retried = 0
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(createElement(MetricCard, {
      title: '提问', asOf: '2026-10-03T16:30:00.000Z', loading: true, error: null, onRetry: () => { retried += 1 }, empty: null, csv: null,
    }))
  })
  assert.ok(host.querySelector('[data-slot=skeleton]'))
  assert.match(host.textContent ?? '', /数据截至 2026-10-04 03:30/)
  await act(async () => {
    root.render(createElement(MetricCard, {
      title: '提问', asOf: ASOF, loading: false, error: '服务暂时不可用（HTTP 500），请稍后重试', onRetry: () => { retried += 1 }, empty: null, csv: null,
    }))
  })
  assert.equal(host.querySelector('[data-slot=skeleton]'), null)
  await act(async () => { button(host, '重试').click() })
  assert.equal(retried, 1)
  await act(async () => { root.unmount() })
  host.remove()
})
