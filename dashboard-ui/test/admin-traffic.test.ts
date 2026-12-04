/** 流量与爬虫 (#1099): snapshot and crawler shaping, three card states, CSV, long paths. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { toCsv } from '../src/admin/metrics-client.ts'
import { crawlerCsv, crawlerGroups, errorPathCsv, errorPaths, isUsageCrawlers, kindLine, usageAvailability, type CrawlerBot } from '../src/admin/traffic-crawlers.ts'
import { isAnalyticsSnapshot, normalizeSnapshot, pageCsv, redactPath, sourceCsv, summarizeSnapshot, snapshotAvailability, type AnalyticsSnapshot } from '../src/admin/traffic-snapshot.ts'
import { createTestServer } from './vite-test-server.ts'

const LONG = `/a/${'earlier-constraint-'.repeat(12)}end`
const SECRET = '80861001'
const FROM = '2026-10-01'
const TO = '2026-10-07'
const NOW = new Date('2026-10-23T02:40:00.000Z')

const snap = (days: AnalyticsSnapshot['days'], since: string | null = '2026-09-01', through: string | null = '2026-10-07'): AnalyticsSnapshot => ({ since, through, days })

test('snapshot sums the window, drops other days, and redacts long digit runs', () => {
  const body = snap([{
    day: '2026-10-03',
    sources: { byKind: { 搜索引擎: 2, 直接: 1, 其他外链: 1 } },
    pages: [
      { path: LONG, views: 4 },
      { path: `/qa/item-${SECRET}-note`, views: 9 },
      { path: '/qa', views: 3 },
    ],
  }, {
    day: '2026-09-01',
    sources: { byKind: { 搜索引擎: 100 } },
    pages: [{ path: '/old', views: 50 }],
  }])
  assert.equal(snapshotAvailability(body, '2026-10-07'), 'ok')
  assert.equal(snapshotAvailability(snap([], null, null), '2026-10-07'), 'missing')
  assert.equal(snapshotAvailability(snap([], '2026-11-01', '2026-11-02'), '2026-10-07'), 'before')
  const summary = summarizeSnapshot(body, '2026-10-01', '2026-10-07')
  assert.equal(summary.sources.total, 4)
  assert.equal(summary.sources.byKind.搜索引擎, 2)
  assert.equal(summary.sources.byKind['AI 搜索'], 0)
  assert.deepEqual(summary.pages.map(page => page.path), [`/qa/item-${SECRET}-note`, LONG, '/qa'])
  const pages = pageCsv(summary.pages)
  const csv = toCsv(pages.headers, pages.rows)
  assert.equal(csv.includes(SECRET), false)
  assert.match(csv, /\[已隐藏\]/)
  assert.match(csv, /earlier-constraint/)
  assert.equal(redactPath(`/qa/item-${SECRET}-note`), '/qa/item-[已隐藏]-note')
  const sources = sourceCsv(summary.sources)
  assert.match(toCsv(sources.headers, sources.rows), /搜索引擎,2,50%/)
  assert.match(toCsv(sources.headers, sources.rows), /其他外链,1,25%/)
  const wire = (path: string, byKind: Record<string, unknown> = { 搜索引擎: 1 }) => ({
    timeZone: 'Australia/Melbourne', from: FROM, to: TO, asOf: '2026-10-03',
    items: [{ day: '2026-10-03', json: { sources: { byKind }, topPages: [{ path, count: 1 }] } }],
  })
  assert.equal(isAnalyticsSnapshot(wire('/qa')), true)
  assert.equal(isAnalyticsSnapshot(wire('/qa', { 搜索引擎: 'x' })), false)
  assert.equal(isAnalyticsSnapshot({ ...wire('/qa'), items: [{ day: 'yesterday', json: {} }] }), false)
  assert.equal(isAnalyticsSnapshot({ since: '2026-09-01', through: '2026-10-07', days: [] }), false, 'the old stand-in shape is not what the Worker sends')
  // A path that is not a plain site path (an address, a query) is left out of the list, not shown.
  assert.deepEqual(normalizeSnapshot(wire('/u/a@b.test') as never).days[0].pages, [])
  assert.deepEqual(normalizeSnapshot(wire('/qa?x=1') as never).days[0].pages, [])
  assert.deepEqual(normalizeSnapshot(wire('/qa', { QQ: 2, 未知: 5 }) as never).days[0].sources.byKind, { QQ: 2 })
  assert.deepEqual(normalizeSnapshot({ ...wire('/qa'), items: [] } as never), { since: null, through: null, days: [] })
})

test('crawler errors split by kind, and an unsplit remainder is 其他', () => {
  const items: CrawlerBot[] = [
    { bot: 'Googlebot', total: 10, errors: 3, kinds: { qa: 7, other: 3 }, kindErrors: { other: 3 } },
    { bot: 'GPTBot', total: 4, errors: 4, kinds: { og: 4 }, kindErrors: { og: 4 } },
    { bot: 'Bingbot', total: 5, errors: 5, kinds: { home: 5 } },
  ]
  assert.equal(isUsageCrawlers({ since: '2026-09-08', weeks: [], crawlers: { from: FROM, to: TO, items } }), true)
  assert.equal(kindLine(items[0]), '问答 7 · 其他 3（出错 3）')
  assert.equal(usageAvailability('2026-09-08', TO), 'ok')
  assert.equal(usageAvailability(null, TO), 'missing')
  assert.equal(usageAvailability('2026-11-01', TO), 'before')
  const rows = errorPaths(items)
  assert.deepEqual(rows.map(row => [row.label, row.path, row.errors]), [
    ['其他', '未归类路径', 8],
    ['og 图', '/og.png', 4],
  ])
  const table = errorPathCsv(rows)
  assert.match(toCsv(table.headers, table.rows), /其他,未归类路径,8/)
  assert.equal(isUsageCrawlers({ since: null, weeks: [], crawlers: { from: FROM, to: TO, items: [{ bot: 'not a bot!', total: 1, errors: 0, kinds: {} }] } }), false)
})

type SnapMode = 'ok' | 'zero' | 'missing' | 'before' | 'bad' | 'down'
type UsageMode = 'ok' | 'empty' | 'missing' | 'before' | 'down'
let snapMode: SnapMode = 'ok'
let usageMode: UsageMode = 'ok'
const calls: string[] = []

const win = new Window({ url: `http://127.0.0.1:4319/admin?tab=traffic&range=custom&from=${FROM}&to=${TO}` })
const install = (key: string, value: unknown) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }) }
install('window', win)
install('document', win.document)
install('HTMLElement', win.HTMLElement)
install('HTMLAnchorElement', win.HTMLAnchorElement)
install('HTMLInputElement', win.HTMLInputElement)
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

const saved: { name: string; blob: Blob }[] = []
URL.createObjectURL = (blob: Blob) => { saved.push({ name: '', blob }); return 'blob:synthetic' }
URL.revokeObjectURL = () => {}
HTMLAnchorElement.prototype.click = function click() { const last = saved.at(-1); if (last) last.name = this.download }

const g = globalThis as typeof globalThis & { fetch: typeof fetch }
g.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input)
  calls.push(url)
  const parsed = new URL(url, 'http://127.0.0.1')
  if (parsed.pathname === '/api/admin/analytics-snapshot') {
    const to = parsed.searchParams.get('to') ?? TO
    if (snapMode === 'missing') return Response.json({ error: 'not found' }, { status: 404 })
    if (snapMode === 'down') return Response.json({ error: 'nope' }, { status: 500 })
    if (snapMode === 'bad') return Response.json({ since: null, through: to, days: [] })
    // The body src/analytics/snapshot.ts readAnalyticsSnapshots sends: one item per written day, detail in `json`.
    const wire = (items: unknown[]) => Response.json({ timeZone: 'Australia/Melbourne', from: parsed.searchParams.get('from') ?? FROM, to, asOf: items.length ? to : null, items })
    if (snapMode === 'before') return wire([])
    if (snapMode === 'zero') return wire([{ day: to, json: { sources: { byKind: { 搜索引擎: 0, 'AI 搜索': 0, QQ: 0, 其他外链: 0, 直接: 0 } }, topPages: [] } }])
    return wire([{
      day: to,
      json: {
        sources: { byKind: { 搜索引擎: 2, 'AI 搜索': 0, QQ: 1, 其他外链: 0, 直接: 1 } },
        topPages: [{ path: LONG, count: 4 }, { path: `/qa/item-${SECRET}-note`, count: 9 }, { path: '/qa', count: 3 }],
        topQuestions: [{ term: '示例问题', count: 2 }],
      },
    }])
  }
  if (parsed.pathname === '/api/usage-stats') {
    const from = parsed.searchParams.get('from') ?? FROM
    const to = parsed.searchParams.get('to') ?? TO
    if (usageMode === 'missing') return Response.json({ error: '账号功能未开启' }, { status: 404 })
    if (usageMode === 'down') return Response.json({ error: 'nope' }, { status: 500 })
    if (usageMode === 'empty') return Response.json({ since: '2026-09-08', weeks: [], crawlers: { from, to, items: [] } })
    if (usageMode === 'before') return Response.json({ since: '2026-11-01', weeks: [], crawlers: { from, to, items: [{ bot: 'Googlebot', total: 10, errors: 3, kinds: { qa: 7, other: 3 }, kindErrors: { other: 3 } }] } })
    return Response.json({
      since: '2026-09-08', weeks: [],
      crawlers: {
        from, to,
        items: [
          { bot: 'Googlebot', total: 10, errors: 3, kinds: { qa: 7, other: 3 }, kindErrors: { other: 3 } },
          { bot: 'GPTBot', total: 4, errors: 4, kinds: { og: 4 }, kindErrors: { og: 4 } },
        ],
      },
    })
  }
  return Response.json({ error: 'not found' }, { status: 404 })
}) as typeof fetch

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  cacheDir: mkdtempSync(path.join(tmpdir(), 'admin-traffic-vite-')),
  optimizeDeps: { include: ['react-day-picker', 'react-day-picker/locale'] },
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
await vite.ssrLoadModule('/src/components/site/RangeCalendar.tsx')
const { TrafficTab } = await vite.ssrLoadModule('/src/admin/TrafficTab.tsx') as { TrafficTab: (props: { from: string; to: string; ready: boolean }) => unknown }
const { DataPage } = await vite.ssrLoadModule('/src/admin/DataPage.tsx') as { DataPage: (props: { now?: Date }) => unknown }
after(() => vite.close())

function button(host: ParentNode, label: string) {
  const found = [...host.querySelectorAll('button')].find(node => node.textContent === label || node.getAttribute('aria-label') === label)
  assert.ok(found, label)
  return found
}

async function mount(node: unknown, props?: Record<string, unknown>) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(createElement(node as never, props))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  return {
    host,
    text: () => host.textContent ?? '',
    card: (label: string) => {
      const found = host.querySelector(`[aria-label="${label}"]`)
      assert.ok(found, label)
      return found
    },
    async click(label: string, root: ParentNode = host) {
      await act(async () => {
        button(root, label).click()
        await new Promise(resolve => setTimeout(resolve, 0))
      })
    },
    async unmount() { await act(async () => { root.unmount() }); host.remove() },
  }
}

test('a loaded tab shows five source buckets, wrapped paths, kind errors, and CSV', async () => {
  snapMode = 'ok'
  usageMode = 'ok'
  calls.length = 0
  saved.length = 0
  const view = await mount(TrafficTab, { from: FROM, to: TO, ready: true })
  try {
    const text = view.text()
    assert.match(text, /搜索引擎/)
    assert.match(text, /AI 搜索/)
    assert.match(text, /QQ/)
    assert.match(text, /其他外链/)
    assert.equal(text.includes('示例问题'), false)
    assert.match(text, /2 · 50%/)
    assert.match(text, /1 · 25%/)
    assert.match(text, /数据截至 2026-10-07 00:00/)
    assert.equal(text.includes(SECRET), false)
    assert.match(text, /\[已隐藏\]/)
    const pageCard = view.card('热门页面')
    const paths = [...pageCard.querySelectorAll('.break-all')]
    const pathCell = paths.find(cell => cell.textContent === LONG)
    assert.ok(pathCell, 'long path is shown')
    assert.match(pathCell.className, /break-all/)
    assert.equal(paths.some(cell => cell.textContent?.includes(SECRET)), false)
    assert.match(pageCard.className, /overflow-hidden/)
    assert.match(text, /Googlebot/)
    assert.match(text, /问答 7 · 其他 3（出错 3）/)
    assert.match(text, /og 图/)
    assert.match(text, /\/og\.png/)
    assert.equal(calls.filter(url => url.includes('/api/admin/analytics-snapshot?')).length, 2)
    assert.equal(calls.filter(url => url.includes(`/api/usage-stats?from=${FROM}&to=${TO}`)).length, 2)
    await view.click('导出热门页面', pageCard)
    const file = saved.at(-1)
    assert.equal(file?.name, `热门页面-${FROM}-${TO}.csv`)
    const csv = await file?.blob.text() ?? ''
    assert.match(csv, /路径,浏览/)
    assert.equal(csv.includes(SECRET), false)
    assert.match(csv, new RegExp(LONG))
  } finally { await view.unmount() }
})

test('empty, missing, no rows, and a failed read stay on their own cards', async () => {
  snapMode = 'zero'
  usageMode = 'empty'
  const zero = await mount(TrafficTab, { from: FROM, to: TO, ready: true })
  try {
    assert.match(zero.card('来源构成').textContent ?? '', /这个区间内是 0。/)
    assert.match(zero.card('热门页面').textContent ?? '', /这个区间内是 0。/)
    assert.match(zero.card('爬虫').textContent ?? '', /这个区间内是 0。/)
    assert.match(zero.card('爬虫出错路径').textContent ?? '', /这个区间内是 0。/)
  } finally { await zero.unmount() }

  snapMode = 'before'
  usageMode = 'ok'
  const before = await mount(TrafficTab, { from: FROM, to: TO, ready: true })
  try {
    assert.match(before.card('来源构成').textContent ?? '', /数据源还没有写入（#1092）。/)
    assert.match(before.card('热门页面').textContent ?? '', /数据源还没有写入（#1092）。/)
    assert.match(before.card('爬虫').textContent ?? '', /Googlebot/)
  } finally { await before.unmount() }

  snapMode = 'ok'
  usageMode = 'before'
  const usageBefore = await mount(TrafficTab, { from: FROM, to: TO, ready: true })
  try {
    assert.match(usageBefore.card('来源构成').textContent ?? '', /搜索引擎/)
    assert.match(usageBefore.card('爬虫').textContent ?? '', /功能上线前没有记录，2026-11-01 起才开始记。/)
    assert.equal((usageBefore.card('爬虫').textContent ?? '').includes('Googlebot'), false)
  } finally { await usageBefore.unmount() }

  snapMode = 'missing'
  usageMode = 'missing'
  const missing = await mount(TrafficTab, { from: FROM, to: TO, ready: true })
  try {
    assert.match(missing.card('热门页面').textContent ?? '', /数据源还没有写入（#1092）。/)
    assert.match(missing.card('爬虫出错路径').textContent ?? '', /数据源还没有写入（#796）。/)
    assert.equal((missing.card('热门页面').textContent ?? '').includes('重试'), false)
  } finally { await missing.unmount() }

  snapMode = 'down'
  usageMode = 'ok'
  calls.length = 0
  const failed = await mount(TrafficTab, { from: FROM, to: TO, ready: true })
  try {
    assert.match(failed.card('来源构成').textContent ?? '', /服务暂时不可用（HTTP 500）/)
    assert.match(failed.card('爬虫').textContent ?? '', /Googlebot/)
    const beforeRetry = calls.filter(url => url.includes('/api/admin/analytics-snapshot?')).length
    const usageBeforeRetry = calls.filter(url => url.includes('/api/usage-stats?')).length
    await failed.click('重试', failed.card('来源构成'))
    assert.ok(calls.filter(url => url.includes('/api/admin/analytics-snapshot?')).length > beforeRetry)
    assert.equal(calls.filter(url => url.includes('/api/usage-stats?')).length, usageBeforeRetry)
  } finally { await failed.unmount() }

  snapMode = 'bad'
  usageMode = 'ok'
  const bad = await mount(TrafficTab, { from: FROM, to: TO, ready: true })
  try {
    assert.match(bad.card('热门页面').textContent ?? '', /服务返回了无法识别的数据/)
  } finally { await bad.unmount() }
})

test('the data page opens 流量与爬虫 from the address and keeps the range there', async () => {
  snapMode = 'ok'
  usageMode = 'ok'
  calls.length = 0
  win.happyDOM.setURL('http://127.0.0.1:4319/admin?tab=traffic&range=7')
  const view = await mount(DataPage, { now: NOW })
  try {
    assert.match(view.text(), /流量与爬虫/)
    assert.match(view.text(), /Googlebot/)
    assert.match(view.text(), /搜索引擎/)
    assert.match(win.location.search, /tab=traffic/)
    assert.match(win.location.search, /range=7/)
    assert.equal(calls.some(url => url.includes('/api/admin/metrics')), false)
    await view.click('30 天')
    assert.match(win.location.search, /range=30/)
    assert.equal(win.location.search.includes('from='), false)
    assert.match(view.text(), /Googlebot/)
    await view.click('问答')
    assert.match(win.location.search, /tab=qa/)
    assert.equal(view.text().includes('Googlebot'), false)
  } finally { await view.unmount() }
})

test('#1506: verified and unverified crawlers are two groups; probe errors stay out of the verified numbers', () => {
  const items: CrawlerBot[] = [
    { bot: 'ClaudeBot', verified: true, statuses: { '2xx': 40, '4xx': 1 }, total: 41, errors: 1, kinds: { qa: 41 }, kindErrors: { qa: 1 } },
    { bot: 'unverified:ClaudeBot', verified: false, statuses: { '2xx': 2, '4xx': 30, '5xx': 1 }, total: 33, errors: 31, kinds: { qa: 2, probe: 30, other: 1 }, kindErrors: { probe: 30, other: 1 } },
    { bot: 'unverified:GPTBot', statuses: { '4xx': 5 }, total: 5, errors: 5, kinds: { probe: 5 }, kindErrors: { probe: 5 } },
  ]
  assert.ok(isUsageCrawlers({ since: null, weeks: [], crawlers: { from: '2026-10-01', to: '2026-10-07', items } }), 'the unverified: prefix is a valid bot name')
  const [real, fake] = crawlerGroups(items)
  assert.deepEqual([real.verified, real.ok, real.clientErrors, real.serverErrors, real.kindErrors], [true, 40, 1, 0, [{ kind: 'qa', label: '问答', errors: 1 }]])
  assert.deepEqual([fake.verified, fake.ok, fake.clientErrors, fake.serverErrors], [false, 2, 35, 1], 'an old build without `verified` is read from the prefix')
  assert.deepEqual(fake.kindErrors.map(k => [k.kind, k.label, k.errors]), [['probe', '敏感文件探测', 35], ['other', '其他', 1]])
  assert.deepEqual(crawlerCsv(items).rows.map(r => r.slice(0, 3)), [['ClaudeBot', '认证', '41'], ['ClaudeBot', '冒充', '33'], ['GPTBot', '冒充', '5']])
})
