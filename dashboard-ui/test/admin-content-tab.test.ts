/** Admin data page, content tab (#1095): three empty states, redaction, and CSV on the #1091 card. */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { emptyCopy, isOpsMetrics, toCsv } from '../src/admin/metrics-client.ts'
import { FORMAT_MESSAGE, contentViews, parseContent, parseOps, parseSnapshot, publicTitle, type CardSource } from '../src/admin/content-metrics.ts'

const AS_OF = '2026-10-23T02:40:00.000Z'
const flow = (added: number, previousAdded = 0) => ({ added, previousAdded, delta: added - previousAdded })
const ready = (body: unknown): CardSource => ({ state: 'ready', body })
const loading: CardSource = { state: 'loading' }
const httpError = (status: number, message: string): CardSource => ({ state: 'error', status, message })
const zeroCopy = emptyCopy({ kind: 'zero', since: null, issue: null })
const beforeCopy = emptyCopy({ kind: 'before-recording', since: null, issue: null })
const missing = (issue: string) => emptyCopy({ kind: 'source-missing', since: null, issue })

function envelope(section: 'content' | 'ops', body: Record<string, unknown>) {
  return {
    section, from: '2026-10-17', to: '2026-10-23', previousFrom: '2026-10-10', previousTo: '2026-10-16',
    previous: { from: '2026-10-10', to: '2026-10-16' }, zone: 'Australia/Melbourne', asOf: AS_OF, empty: null, ...body,
  }
}

function contentBody(kind: 'sample' | 'zero') {
  const n = (value: number) => kind === 'zero' ? 0 : value
  return envelope('content', {
    content: {
      entries: { total: n(37), byStatus: { draft: n(5), published: n(30), hidden: n(2) }, featured: n(12), ...flow(n(4), n(3)), featuredAdded: n(2), previousFeaturedAdded: n(1), featuredDelta: n(1) },
      knowledge: { total: n(18), ...flow(n(2), n(2)) },
      qa: { total: n(42), ...flow(n(5), n(4)) },
      interviews: { total: n(9), byState: { pending: n(2), published: n(6), hidden: n(1), withdrawn: 0 }, ...flow(n(1), n(1)) },
      topics: { total: n(6), ...flow(n(1), 0) },
      assignments: { total: n(20), byStatus: { applied: n(16), pending: n(4) }, ...flow(n(3), n(2)) },
    },
    review: {
      entryPending: { count: n(3), ...flow(n(1), n(1)) },
      nominationsOpen: { count: n(2), ...flow(n(1), 0) },
      interviewsPending: { count: n(2), ...flow(n(1), 0) },
      reviewCandidates: { count: n(4), added: null, previousAdded: null, delta: null },
      quarantined: { count: n(1), ...flow(n(1), 0) },
    },
  })
}

function opsBody(kind: 'sample' | 'zero') {
  const zero = kind === 'zero'
  const reportRate = zero ? null : Math.round((6 / 7) * 10000) / 10000
  const mailRate = zero ? null : Math.round((8 / 9) * 10000) / 10000
  const rateDelta = (rate: number | null) => rate === null ? null : Math.round((rate - 1) * 10000) / 10000
  return envelope('ops', {
    metrics: { reportWindow: 'ok', crawler5xx: { value: zero ? 0 : 3, previous: 0 }, feedbackBacklog: { value: 0, previous: zero ? 0 : 1 } },
    reports: {
      runs: {
        total: zero ? 0 : 7, published: zero ? 0 : 6,
        byStatus: zero ? {} : { review_accepted: 6, failed: 1, leaked_status_token: 2 },
        byReason: zero ? {} : { '': 6, coverage_raw_incomplete: 1, 'secret@example.com': 2 },
        previousTotal: zero ? 0 : 6, previousPublished: zero ? 0 : 6, delta: zero ? 0 : 1, publishedDelta: 0,
      },
      deliveries: { byState: { sending: 0, sent: zero ? 0 : 6, failed: zero ? 0 : 1, unknown: 0 }, successRate: reportRate, previousSuccessRate: zero ? null : 1, delta: rateDelta(reportRate) },
    },
    mail: {
      subscribers: { enabled: zero ? 0 : 9, byKind: { weekly: zero ? 0 : 6, release: zero ? 0 : 3 }, updated: zero ? 0 : 2, previousUpdated: zero ? 0 : 1, delta: zero ? 0 : 1 },
      deliveries: { byStatus: { sending: 0, sent: zero ? 0 : 8, failed: zero ? 0 : 1 }, successRate: mailRate, previousSuccessRate: zero ? null : 1, delta: rateDelta(mailRate) },
    },
  })
}

test('inventory keeps a real zero and the queue that has no previous window', () => {
  const cards = contentViews({ content: ready(contentBody('sample')), ops: loading, snapshot: loading })
  const inventory = cards.find(card => card.id === 'inventory')!
  const queue = cards.find(card => card.id === 'queue')!
  assert.match(inventory.note, /对比 2026-10-10 至 2026-10-16/)
  assert.match(queue.kpis.find(item => item.label === '未通过候选')!.hint, /不算环比/)
  assert.equal(inventory.csv?.text.startsWith('\uFEFF'), true)
  assert.equal(inventory.csv?.text.includes('37'), true)
  assert.equal(inventory.csv?.text.slice(1).includes('\uFEFF'), false)
  const quiet = contentViews({ content: ready(contentBody('zero')), ops: loading, snapshot: loading })
  assert.equal(quiet.find(card => card.id === 'inventory')!.zero, zeroCopy)
  assert.match(quiet.find(card => card.id === 'inventory')!.csv?.text ?? '', /条目,0,/)
  assert.equal(parseContent({ section: 'content', recording: false }), 'before-recording')
  const before = contentViews({ content: ready({ section: 'content', recording: false }), ops: loading, snapshot: loading })
  assert.equal(before.find(card => card.id === 'inventory')!.empty?.kind, 'before-recording')
  assert.equal(before.find(card => card.id === 'inventory')!.csv, null)
})

test('report text outside the allowlist folds into 其他, and a missing snapshot is not a zero', () => {
  const ops = parseOps(opsBody('sample'))
  assert.ok(ops && ops !== 'before-recording')
  assert.equal(isOpsMetrics(opsBody('sample')), true)
  const dumped = JSON.stringify(ops)
  assert.equal(dumped.includes('leaked_status_token'), false)
  assert.equal(dumped.includes('secret@example.com'), false)
  assert.equal(ops.reports.runs.byStatus['其他'], 2)
  const cards = contentViews({ content: loading, ops: ready(opsBody('sample')), snapshot: httpError(404, '内容暂不可用') })
  assert.equal(cards.find(card => card.id === 'reports')!.kpis.find(item => item.label === '投递成功率')!.value, '85.7%')
  assert.match(cards.find(card => card.id === 'mail')!.kpis[0].hint, /同一人打开两项算两个/)
  for (const id of ['hot', 'recheck', 'search']) {
    const card = cards.find(item => item.id === id)!
    assert.equal(card.empty && emptyCopy(card.empty), missing('1092'))
    assert.equal(card.csv, null)
    assert.equal(card.retry, null)
  }
  const gone = contentViews({ content: httpError(404, '内容暂不可用'), ops: loading, snapshot: loading })
  assert.equal(gone.find(card => card.id === 'inventory')!.empty && emptyCopy(gone.find(card => card.id === 'inventory')!.empty!), missing('1089'))
})

test('unsafe titles are dropped, a completion outside 0–1 is a dash, and CSV quotes commas', () => {
  assert.equal(publicTitle('reader@example.com'), '')
  assert.equal(publicTitle('示例１２３４５'), '')
  const body = {
    from: '2026-10-17', to: '2026-10-23', through: '2026-10-23', asOf: AS_OF,
    days: [{
      day: '2026-10-23', searches: 24, searches_zero_result: 5,
      json: {
        content: [
          { type: '条目', id: 'entry-1', title: '他说"你好", 然后', opens: 20, dwellSeconds: 95, completionRate: 1.4 },
          { type: '问答', id: 'qa-hidden', title: 'reader@example.com', opens: 21, dwellSeconds: 90000, completionRate: 0.2 },
        ],
        review: [{ type: '精华', id: 'k-1', title: '示例１２３４５', notUseful: 3, reasons: { outdated: 2, private: 9 } }],
        zeroTerms: [{ term: '示例：本地模型', count: 2 }, { term: '订单12345', count: 4 }],
      },
    }, { day: '2020-01-01', searches: 100, searches_zero_result: 100, json: { content: [{ type: '条目', id: 'old', title: '旧日标题', opens: 9, dwellSeconds: 10, completionRate: 1 }] } }],
  }
  const snap = parseSnapshot(body)
  assert.ok(snap)
  assert.equal(snap.searches, 24)
  assert.equal(snap.hot.find(item => item.opens === 21)?.title, '（无标题）')
  assert.equal(snap.review[0].title, '（无标题）')
  assert.deepEqual(snap.zeroTerms, [{ term: '示例：本地模型', count: 2 }])
  assert.equal(snap.rateLimited, null)
  const cards = contentViews({ content: loading, ops: loading, snapshot: ready(body) })
  const hot = cards.find(card => card.id === 'hot')!
  const search = cards.find(card => card.id === 'search')!
  assert.deepEqual(hot.rows[0], ['问答', '（无标题）', '21', '—', '20.0%'])
  assert.deepEqual(hot.rows[1], ['条目', '他说"你好", 然后', '20', '2 分', '—'])
  assert.deepEqual(cards.find(card => card.id === 'recheck')!.rows[0], ['精华', '（无标题）', '3', '过时 2'])
  assert.equal(search.kpis.find(item => item.label === '搜索次数')!.value, '24')
  assert.equal(search.kpis.find(item => item.label === '限流')!.value, '—')
  assert.equal(search.kpis.find(item => item.label === '限流')!.hint, missing('1092'))
  assert.match(hot.csv?.text ?? '', /"他说""你好"", 然后"/)
  const shown = JSON.stringify(cards)
  assert.equal(shown.includes('@'), false)
  assert.equal(shown.includes('12345'), false)
  assert.equal(shown.includes('旧日标题'), false)
  assert.equal(toCsv(['标题'], [['他说"你好", 然后']]), '\uFEFF标题\r\n"他说""你好"", 然后"')
  const broken = contentViews({ content: ready({ section: 'content' }), ops: loading, snapshot: loading })
  assert.equal(broken.find(card => card.id === 'inventory')!.error, FORMAT_MESSAGE)
})

test('nightly snapshot items supply search counts, top content and zero terms', () => {
  const snap = parseSnapshot({
    timeZone: 'Australia/Melbourne', from: '2026-10-17', to: '2026-10-23', asOf: '2026-10-23',
    items: [{
      period: 'day', day: '2026-10-23', searches: 11, searches_zero_result: 3,
      json: {
        topContent: [{ type: '条目', id: 'e1', title: '示例条目', opens: 4 }],
        topZeroTerms: [{ term: '没有的词', count: 1 }],
      },
    }],
  })
  assert.ok(snap)
  assert.equal(snap.tone, 'ready')
  assert.equal(snap.searches, 11)
  assert.equal(snap.zeroResults, 3)
  assert.equal(snap.rateLimited, null)
  assert.equal(snap.through, '2026-10-23')
  assert.equal(snap.hot[0]?.title, '示例条目')
  assert.equal(snap.hot[0]?.opens, 4)
  assert.equal(snap.hot[0]?.dwell, null)
  assert.deepEqual(snap.zeroTerms, [{ term: '没有的词', count: 1 }])
  assert.equal(snap.review.length, 0)
})

const NOW = new Date(AS_OF)
const win = new Window({ url: 'http://127.0.0.1:4319/admin?tab=content&range=7' })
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

type Mode = 'sample' | 'zero' | 'before' | 'snapshot-404' | 'content-404' | 'content-500' | 'bad'
let mode: Mode = 'sample'
const calls: string[] = []
const saved: { name: string; blob: Blob }[] = []
URL.createObjectURL = (blob: Blob) => { saved.push({ name: '', blob }); return 'blob:synthetic' }
URL.revokeObjectURL = () => {}
HTMLAnchorElement.prototype.click = function click() { const last = saved.at(-1); if (last) last.name = this.download }

const sampleSnapshot = {
  from: '2026-10-17', to: '2026-10-23', through: '2026-10-23', asOf: AS_OF, firstDay: '2026-01-01',
  days: [{
    day: '2026-10-23', searches: 24, searches_zero_result: 5, searchRateLimited: 2,
    json: {
      content: [
        { type: '条目', id: 'entry-demo-1', title: '示例：什么时候该拆成多个 agent', opens: 18, dwellSeconds: 95, completionRate: 0.42 },
        { type: '问答', id: 'qa-demo-2', title: '示例：缓存要先测量再上', opens: 11, dwellSeconds: 40, completionRate: 0.2 },
      ],
      review: [{ type: '精华', id: 'k-demo-3', title: '示例：评测集要多少条', notUseful: 3, reasons: { outdated: 2, off_target: 1 } }],
      zeroTerms: [{ term: '示例：仓库里的评测', count: 3 }],
    },
  }],
}

g.fetch = (async (url: string) => {
  const target = new URL(String(url), 'http://127.0.0.1')
  calls.push(target.pathname + target.search)
  const params = target.searchParams
  if (target.pathname === '/api/admin/analytics-snapshot') {
    if (mode === 'snapshot-404') return Response.json({ error: '内容暂不可用' }, { status: 404 })
    if (mode === 'before') return Response.json({ available: false, reason: 'before-recording' })
    if (mode === 'zero') {
      const day = params.get('to') ?? '2026-10-23'
      return Response.json({ from: params.get('from'), to: day, through: day, days: [{ day, searches: 0, searches_zero_result: 0, searchRateLimited: 0, json: {} }] })
    }
    const from = params.get('from') ?? sampleSnapshot.from
    const to = params.get('to') ?? sampleSnapshot.to
    return Response.json({ ...sampleSnapshot, from, to, through: to, days: [{ ...sampleSnapshot.days[0], day: to }] })
  }
  const section = params.get('section')
  if (section === 'content') {
    if (mode === 'content-500') return Response.json({ error: '统计暂不可用' }, { status: 500 })
    if (mode === 'content-404') return Response.json({ error: '内容暂不可用' }, { status: 404 })
    if (mode === 'bad') return Response.json({ section: 'content' })
    if (mode === 'before') return Response.json({ section: 'content', recording: false })
    return Response.json(contentBody(mode === 'zero' ? 'zero' : 'sample'))
  }
  if (section === 'ops') {
    if (mode === 'before') return Response.json({ section: 'ops', recording: false })
    return Response.json(opsBody(mode === 'zero' ? 'zero' : 'sample'))
  }
  return Response.json({ error: 'nope' }, { status: 404 })
}) as typeof fetch

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  cacheDir: mkdtempSync(path.join(tmpdir(), 'admin-content-vite-')),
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
const { ContentTab } = await vite.ssrLoadModule('/src/admin/ContentTab.tsx') as { ContentTab: (props: { from: string; to: string; ready: boolean }) => unknown }
after(() => vite.close())

function button(host: HTMLElement, label: string) {
  const found = [...host.querySelectorAll('button')].find(node => node.textContent === label || node.getAttribute('aria-label') === label)
  assert.ok(found, label)
  return found
}

async function mount(href = 'http://127.0.0.1:4319/admin?tab=content&range=7') {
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

test('the content tab shows the counts, hides a narrow column class, and exports the card text', async () => {
  mode = 'sample'
  const view = await mount()
  try {
    const text = () => view.host.textContent ?? ''
    assert.match(text(), /墨尔本时间 2026-10-23 13:40/)
    assert.match(text(), /37/)
    assert.match(text(), /85\.7%/)
    assert.match(text(), /同一人打开两项算两个/)
    assert.match(text(), /示例：什么时候该拆成多个 agent/)
    assert.match(text(), /2 分/)
    assert.equal(text().includes('@'), false)
    assert.equal(view.host.querySelector('[data-card=hot] th.data-col-secondary')?.textContent, '停留')
    assert.equal(view.host.querySelector('[data-card=hot] td.data-num')?.textContent, '18')
    assert.ok(view.host.querySelector('[data-card=reports] td.data-num'))
    assert.match(calls.find(url => url.includes('section=content')) ?? '', /from=2026-10-17&to=2026-10-23/)
    assert.equal(calls.some(url => url.startsWith('/api/admin/analytics-snapshot?')), true)
    await view.click('导出内容库存')
    const file = saved.at(-1)
    assert.equal(file?.name, '内容库存.csv')
    const csv = await file?.blob.text() ?? ''
    assert.match(csv, /条目,37,/)
    assert.equal(csv.includes('@'), false)
    await view.click('30 天')
    assert.match(win.location.search, /range=30/)
    const contentCalls = calls.filter(url => url.includes('section=content'))
    assert.match(contentCalls.at(-1) ?? '', /from=2026-09-24&to=2026-10-23/)
    await view.click('流量与爬虫')
    assert.match(text(), /来源构成/)
    const afterLeave = calls.filter(url => url.includes('section=content')).length
    await view.click('内容与知识库')
    assert.match(text(), /37/)
    assert.equal(calls.filter(url => url.includes('section=content')).length > afterLeave, true)
  } finally { await view.unmount() }
})

test('a real zero still shows the number and a CSV, and the other two empties do not', async () => {
  mode = 'zero'
  const quiet = await mount()
  try {
    const inventory = quiet.host.querySelector('[data-card=inventory]')
    assert.equal(inventory?.getAttribute('data-tone'), 'zero')
    assert.match(inventory?.textContent ?? '', new RegExp(zeroCopy))
    assert.match(inventory?.textContent ?? '', /条目/)
    assert.ok(inventory?.querySelector('[aria-label="导出内容库存"]'))
    await quiet.click('导出内容库存')
    assert.match(await saved.at(-1)?.blob.text() ?? '', /条目,0,/)
    assert.equal(quiet.host.querySelector('[data-card=search]')?.getAttribute('data-tone'), 'zero')
  } finally { await quiet.unmount() }

  mode = 'before'
  const early = await mount()
  try {
    const inventory = early.host.querySelector('[data-card=inventory]')
    assert.equal(inventory?.getAttribute('data-tone'), 'before-recording')
    assert.match(inventory?.textContent ?? '', new RegExp(beforeCopy))
    assert.equal(inventory?.querySelector('button'), null)
    assert.equal((early.host.textContent ?? '').includes('37'), false)
    assert.equal(early.host.querySelector('[data-card=hot]')?.getAttribute('data-tone'), 'before-recording')
    assert.equal(early.host.querySelector('[data-card=reports]')?.getAttribute('data-tone'), 'before-recording')
  } finally { await early.unmount() }

  mode = 'snapshot-404'
  const missingSnapshot = await mount()
  try {
    assert.match(missingSnapshot.host.querySelector('[data-card=hot]')?.textContent ?? '', /数据源还没有写入（#1092）。/)
    assert.equal(missingSnapshot.host.querySelector('[data-card=hot] button'), null)
    assert.match(missingSnapshot.host.querySelector('[data-card=inventory]')?.textContent ?? '', /37/)
    assert.match(missingSnapshot.host.querySelector('[data-card=reports]')?.textContent ?? '', /85\.7%/)
  } finally { await missingSnapshot.unmount() }

  mode = 'content-404'
  const missingMetrics = await mount()
  try {
    assert.match(missingMetrics.host.querySelector('[data-card=inventory]')?.textContent ?? '', /数据源还没有写入（#1089）。/)
    assert.equal(missingMetrics.host.querySelector('[data-card=inventory] button'), null)
    assert.equal(missingMetrics.host.querySelector('[data-card=queue]')?.getAttribute('data-tone'), 'source-missing')
    assert.match(missingMetrics.host.querySelector('[data-card=search]')?.textContent ?? '', /24/)
  } finally { await missingMetrics.unmount() }
})

test('a failed content card retries alone, and an unreadable body stays on that card', async () => {
  mode = 'content-500'
  const failed = await mount()
  try {
    assert.match(failed.host.querySelector('[data-card=inventory]')?.textContent ?? '', /服务暂时不可用（HTTP 500）/)
    assert.match(failed.host.querySelector('[data-card=reports]')?.textContent ?? '', /85\.7%/)
    const contentBefore = calls.filter(url => url.includes('section=content')).length
    const opsBefore = calls.filter(url => url.includes('section=ops')).length
    const snapshotBefore = calls.filter(url => url.includes('/api/admin/analytics-snapshot')).length
    await failed.click('重试')
    assert.equal(calls.filter(url => url.includes('section=content')).length, contentBefore + 1)
    assert.equal(calls.filter(url => url.includes('section=ops')).length, opsBefore)
    assert.equal(calls.filter(url => url.includes('/api/admin/analytics-snapshot')).length, snapshotBefore)
  } finally { await failed.unmount() }

  mode = 'bad'
  const broken = await mount()
  try {
    assert.match(broken.host.querySelector('[data-card=inventory]')?.textContent ?? '', new RegExp(FORMAT_MESSAGE))
    assert.equal(broken.host.querySelector('[data-card=reports]')?.getAttribute('data-tone'), 'ready')
  } finally { await broken.unmount() }

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(ContentTab, { from: '', to: '', ready: false })) })
  assert.match(host.textContent ?? '', /先选择起止日期/)
  assert.equal(host.querySelector('[data-card]'), null)
  await act(async () => { root.unmount() })
  host.remove()
})
