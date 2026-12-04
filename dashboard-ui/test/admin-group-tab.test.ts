/** Admin 数据 / 群聊 (#1096, #1123). Counts from section=group; activity cards from /api/stats (session_daily_stats_by_group). */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { deltaText, emptyCopy } from '../src/admin/metrics-client.ts'
import { activityCsv, alertsCsv, answersCsv, parseActivity, refusalsCsv, UNWRITTEN, unwrittenCsv } from '../src/admin/group-metrics.ts'
import { isGroupWire, isHealthWire, normalizeGroupTab } from '../src/admin/wire.ts'
import { createTestServer } from './vite-test-server.ts'

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
const ASOF = '2026-10-23T02:40:00.000Z'
const app = read('../src/AdminApp.tsx')
const tab = read('../src/admin/GroupTab.tsx')
const page = read('../src/admin/DataPage.tsx')

// The bodies below have the shape src/admin-metrics/{group,health}.ts send; test/admin-metrics-contract.ts pins that
// against the real handlers. Rows are invented.
const compare = (current: number | null, previous: number | null) => ({ current, previous, ratio: previous ? (current! - previous) / previous : null })
const head = (section: string) => ({
  section, zone: 'Australia/Melbourne', from: '2026-10-17', to: '2026-10-23',
  previous: { from: '2026-10-10', to: '2026-10-16' }, asOf: ASOF,
})
const groupWire = (turns: number, previous: number, status: Record<string, number>) => ({
  ...head('group'),
  turns: compare(turns, previous), answered: compare(status.ok, 40),
  status: Object.fromEntries(Object.entries(status).map(([key, n]) => [key, compare(n, 1)])),
  failures: turns ? { service: compare(3, 2) } : {},
  fallback: compare(turns ? 4 : 0, 3), fallbackShare: { current: null, previous: null, points: null }, toolCalls: compare(turns ? 11 : 0, 9),
  p50Ms: compare(turns ? 1800 : null, null), p95Ms: compare(turns ? 6400 : null, null), refusalHits: compare(turns ? 6 : 0, turns ? 9 : 0),
  days: [],
})
const healthWire = (alerts = { groups: 3, ingestFailures: 5, ingestAlerted: 1, mentionAlerted: 0 }) => ({
  ...head('health'),
  web: { failed: compare(0, 0), timeout: compare(0, 0), days: [] },
  group: { failed: compare(0, 0), timeout: compare(0, 0), fallback: compare(0, 0), days: [] },
  alerts,
})
const sample = groupWire(54, 48, { ok: 45, refused: 2, failed: 3, timeout: 2, aborted: 2, dropped: 0 })
const health = healthWire()

const stats = {
  from: '2026-10-17', to: '2026-10-23', rollup: 'ok', latestDay: '2026-10-23', generatedAt: ASOF,
  dailyTrend: [{ date: '2026-10-22', user: 120, bot: 30 }, { date: '2026-10-23', user: 80, bot: 20 }],
  totalUser: 200, totalBot: 50, activeSpeakers: 7,
  hotTopics: [{ sample: '示例话题：周末评测', count: 5 }, { sample: '示例话题：模型切换', count: 3 }],
}
const statsQuiet = { from: '2026-10-17', to: '2026-10-23', rollup: 'empty', latestDay: '2026-10-23', dailyTrend: [], totalUser: 0, totalBot: 0, activeSpeakers: 0, hotTopics: [] }
const statsNone = { ...statsQuiet, rollup: 'unproduced', latestDay: null }

const zeros = groupWire(0, 0, { ok: 0, refused: 0, failed: 0, timeout: 0, aborted: 0, dropped: 0 })
const quietHealth = healthWire({ groups: 3, ingestFailures: 0, ingestAlerted: 0, mentionAlerted: 0 })

test('group counts read the Worker body, and the ratio uses the page wording', () => {
  assert.equal(isGroupWire(sample), true)
  assert.equal(isHealthWire(health), true)
  const parsed = normalizeGroupTab(sample, health.alerts)
  assert.equal(parsed.metrics?.answers.value, 54)
  assert.deepEqual(parsed.metrics?.alerts, { ingestAlerting: 1, previous: null, ingestFailures: 5, mentionOpen: 0 })
  assert.equal(deltaText({ value: 54, previous: 48 }, 'count'), '+12.5%')
  assert.equal(deltaText({ value: 6, previous: 9 }, 'count'), '-33.3%')
  assert.equal(deltaText({ value: 1, previous: 0 }, 'count'), '上期为 0')
  assert.equal(deltaText({ value: 1, previous: null }, 'count'), '上期没有记录')
  assert.match(answersCsv(parsed), /群聊回答量,54,48/)
  assert.match(refusalsCsv(parsed), /拒答次数,6,9,只计次数/)
  assert.match(alertsCsv(parsed), /接入失败告警,1,,只计群数/)
  const messages = unwrittenCsv('消息量')
  assert.match(messages, new RegExp(UNWRITTEN.replace(/[()]/g, '\\$&')))
  assert.equal(messages.replaceAll(UNWRITTEN, '').match(/\d/), null)
  assert.match(answersCsv(normalizeGroupTab(zeros, null)), /这个区间内是 0/)
  assert.equal(emptyCopy({ kind: 'source-missing', since: null, issue: '887' }), UNWRITTEN)
})

test('a body that is not the Worker shape is refused, and fields the tab does not draw never reach it', () => {
  assert.equal(isGroupWire({ ...sample, status: { ok: sample.status.ok } }), false)
  assert.equal(isGroupWire({ ...sample, turns: { current: '54', previous: 48 } }), false)
  assert.equal(isGroupWire({ ...sample, section: 'qa' }), false)
  assert.equal(isGroupWire({ ...sample, failures: { u10001: compare(1, 0) } }), false)
  assert.equal(isGroupWire({ section: 'group', from: '2026-10-17', to: '2026-10-23', previousFrom: '2026-10-10', previousTo: '2026-10-16', asOf: ASOF, empty: null, metrics: { answers: { value: 54 } } }), false, 'the old nested shape')
  assert.equal(isHealthWire({ ...health, alerts: { groups: 3 } }), false)
  const extra = normalizeGroupTab({ ...sample, groupId: '10001', messages: 999, topics: ['示例话题'] } as never, null)
  assert.equal(JSON.stringify(extra).includes('10001'), false)
  assert.equal(JSON.stringify(extra).includes('999'), false)
  assert.equal(JSON.stringify(extra).includes('示例话题'), false)
  assert.equal(normalizeGroupTab(sample, null).metrics?.alerts, null)
})

test('群聊 is a tab of the data page and reads the daily summary for its activity cards', () => {
  const nav = app.slice(app.indexOf("...(admin ? ["), app.indexOf('] : [])'))
  assert.match(nav, /\['data', '数据', ChartLine\]/)
  assert.equal(app.includes("tab === 'data' ? <DataPage />"), true)
  assert.equal(page.includes("selection.tab === 'group'"), true)
  assert.equal(page.includes('<GroupTab'), true)
  assert.match(tab, /\/api\/stats\?/)
  assert.equal(tab.includes(UNWRITTEN), false)
  assert.equal(tab.includes('固定'), false)
  assert.match(tab, /data-kpis cols-3/)
  assert.equal(tab.includes('data-col-secondary'), false)
  assert.match(tab, /data-table-scroll/)
  const css = read('../src/app.css')
  assert.match(css, /\.data-table-scroll \{[^}]*max-width:\s*100%/)
  assert.match(css, /\.data-table-scroll \{[^}]*overflow-x:\s*auto/)
  assert.match(css, /\.data-tabs \{[^}]*overflow-x: auto/)
  assert.equal(page.includes('按北京时间'), false)
})

const win = new Window({ url: 'http://127.0.0.1:4319/admin?tab=group&range=7' })
const g = globalThis as typeof globalThis & Record<string, unknown>
const install = (key: string, value: unknown) => { g[key] = value }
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

type Mode = 'ok' | 'quiet' | 'none' | 'badstats' | 'zero' | 'error' | 'malformed' | 'extra' | 'hang'
let mode: Mode = 'ok'
const hangs: { url: string; resolve: (response: Response) => void }[] = []
const calls: string[] = []
const saved: { name: string; blob: Blob }[] = []
install('fetch', (async (url: string) => {
  calls.push(String(url))
  if (String(url).startsWith('/api/stats')) {
    if (mode === 'quiet') return Response.json(statsQuiet)
    if (mode === 'none') return Response.json(statsNone)
    if (mode === 'badstats') return Response.json({ ...stats, speakers: ['群友1'] })
    if (mode === 'hang') return new Promise<Response>(resolve => { hangs.push({ url: String(url), resolve }) })
    if (mode === 'error') return Response.json({ error: 'nope' }, { status: 500 })
    return Response.json(stats)
  }
  if (mode === 'hang') return new Promise<Response>(resolve => { hangs.push({ url: String(url), resolve }) })
  if (mode === 'error') return Response.json({ error: 'nope' }, { status: 500 })
  if (String(url).includes('section=health')) return Response.json(mode === 'zero' ? quietHealth : health)
  if (mode === 'malformed') return Response.json({ ...sample, status: {} })
  if (mode === 'extra') return Response.json({ ...sample, groupId: '10001', messages: 999, topics: ['群友1'] })
  if (mode === 'zero') return Response.json(zeros)
  return Response.json(sample)
}) as typeof fetch)
URL.createObjectURL = (blob: Blob) => { saved.push({ name: '', blob }); return 'blob:synthetic' }
URL.revokeObjectURL = () => {}
win.HTMLAnchorElement.prototype.click = function click() {
  const last = saved.at(-1)
  if (last) last.name = this.download
}

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const loaded = await vite.ssrLoadModule('/src/admin/GroupTab.tsx') as { GroupTab: (props: { from: string; to: string; ready: boolean }) => unknown }
const pageLoaded = await vite.ssrLoadModule('/src/admin/DataPage.tsx') as { DataPage: (props: { now?: Date }) => unknown }
const GroupTab = loaded.GroupTab
const DataPage = pageLoaded.DataPage
test.after(() => vite.close())

function button(host: ParentNode, label: string) {
  const found = [...host.querySelectorAll('button')].find(node => node.textContent === label || node.getAttribute('aria-label') === label)
  assert.ok(found, label)
  return found
}

async function mount(t: { after: (fn: () => Promise<void>) => void }, node: unknown, props?: Record<string, unknown>) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(node as never, props)) })
  let gone = false
  const unmount = async () => { if (gone) return; gone = true; await act(async () => { root.unmount() }); host.remove() }
  t.after(unmount)
  return {
    host,
    card(title: string) {
      const found = [...host.querySelectorAll('[data-slot=card]')].find(item => item.querySelector('h2')?.textContent === title)
      assert.ok(found, title)
      return found
    },
    async click(label: string, scope?: ParentNode) {
      await act(async () => { button(scope ?? host, label).click() })
    },
    unmount,
  }
}

async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

test('the tab shows answer, refusal and alert counts, and activity totals from the daily summary', async t => {
  mode = 'ok'
  calls.length = 0
  const view = await mount(t, GroupTab, { from: '2026-10-17', to: '2026-10-23', ready: true })
  await settle()
  const text = view.host.textContent ?? ''
  assert.equal(view.card('群聊回答量').querySelector('.text-3xl')?.textContent, '54')
  assert.match(text, /环比 \+12\.5%/)
  assert.equal(view.card('拒答次数').querySelector('.text-3xl')?.textContent, '6')
  assert.equal(view.card('接入失败告警').querySelector('.text-3xl')?.textContent, '1')
  const status = view.card('回答状态')
  assert.deepEqual([...status.querySelectorAll('th')].map(node => node.textContent), ['状态', '次数', '占比'])
  assert.equal(status.querySelector('.data-col-secondary'), null)
  assert.ok(status.querySelector('.data-table-scroll'))
  assert.equal(status.querySelector('td.data-num')?.textContent, '45')
  assert.match(status.textContent ?? '', /83%/)
  assert.match(text, /数据截至/)
  assert.match(text, /墨尔本时间/)
  assert.equal(view.host.querySelectorAll('[data-slot=card]').length, 7)
  assert.equal(view.card('消息量').querySelector('.text-3xl')?.textContent, '250')
  assert.match(view.card('消息量').textContent ?? '', /群友 200 · 机器人 50/)
  assert.equal(view.card('参与群友').querySelector('.text-3xl')?.textContent, '7')
  const topics = view.card('热门话题').textContent ?? ''
  assert.match(topics, /示例话题：周末评测5/)
  assert.match(topics, /示例话题：模型切换3/)
  for (const title of ['消息量', '参与群友', '热门话题']) assert.equal((view.card(title).textContent ?? '').includes('还没有写入'), false, title)
  assert.equal(text.includes('999'), false)
  assert.equal(text.includes('10001'), false)
  assert.ok(calls.includes('/api/admin/metrics?section=group&from=2026-10-17&to=2026-10-23'))
  assert.ok(calls.includes('/api/admin/metrics?section=health&from=2026-10-17&to=2026-10-23'))
  assert.ok(calls.includes('/api/stats?from=2026-10-17&to=2026-10-23'))
  saved.length = 0
  await view.click('导出消息量', view.card('消息量'))
  const exported = saved.at(-1)
  assert.equal(exported?.name, '消息量-2026-10-17-2026-10-23.csv')
  const csv = await exported?.blob.text() ?? ''
  assert.match(csv, /消息量,250,,/)
  assert.match(csv, /群友消息,200/)
  assert.match(csv, /机器人消息,50/)
})

test('a range with no summary row shows the empty state, and a quiet window is 0, not unwritten', async t => {
  mode = 'none'
  const none = await mount(t, GroupTab, { from: '2026-10-17', to: '2026-10-23', ready: true })
  await settle()
  for (const title of ['消息量', '参与群友', '热门话题']) {
    const body = none.card(title).textContent ?? ''
    assert.match(body, /数据源还没有写入（#887）。/, title)
    assert.equal(none.card(title).querySelector('.text-3xl'), null, title)
  }
  assert.equal(none.card('群聊回答量').querySelector('.text-3xl')?.textContent, '54')
  await none.unmount()

  mode = 'quiet'
  const quiet = await mount(t, GroupTab, { from: '2026-10-17', to: '2026-10-23', ready: true })
  await settle()
  for (const title of ['消息量', '参与群友', '热门话题']) {
    const body = quiet.card(title).textContent ?? ''
    assert.match(body, /这个区间内是 0。/, title)
    assert.equal(body.includes('还没有写入'), false, title)
  }
  await quiet.unmount()
})

test('a summary body with a speaker list is not drawn', async t => {
  mode = 'badstats'
  const bad = await mount(t, GroupTab, { from: '2026-10-17', to: '2026-10-23', ready: true })
  await settle()
  assert.match(bad.card('消息量').textContent ?? '', /无法识别的数据/)
  assert.equal((bad.card('消息量').textContent ?? '').includes('250'), false)
  assert.equal(bad.card('群聊回答量').querySelector('.text-3xl')?.textContent, '54')
  await bad.unmount()
})

test('parseActivity sums only counts and topic text, and drops topics that look like ids', () => {
  const ok = parseActivity(stats)
  assert.deepEqual(ok, { state: 'data', user: 200, bot: 50, speakers: 7, topics: [{ sample: '示例话题：周末评测', count: 5 }, { sample: '示例话题：模型切换', count: 3 }], latestDay: '2026-10-23', asOf: ASOF })
  assert.deepEqual(parseActivity(statsQuiet), { state: 'zero', latestDay: '2026-10-23', asOf: null })
  assert.deepEqual(parseActivity(statsNone), { state: 'unproduced', latestDay: null, asOf: null })
  assert.equal(parseActivity({ ...stats, totalUser: -1 }), null)
  assert.equal(parseActivity({ ...stats, dailyTrend: 'x' }), null)
  const ids = parseActivity({ ...stats, hotTopics: [{ sample: '联系 12345678', count: 4 }, { sample: 'x'.repeat(60), count: 3 }] })
  assert.equal(ids?.state === 'data' && ids.topics.length, 1)
  assert.equal(ids?.state === 'data' && ids.topics[0].sample.length, 41)
  assert.match(activityCsv('参与群友', ok!), /参与群友,7,,只计人数/)
  assert.match(activityCsv('热门话题', ok!), /示例话题：周末评测,5/)
  assert.match(activityCsv('消息量', parseActivity(statsNone)!), /数据源还没有写入（#887）。/)
})

test('an activity field on the payload is not drawn', async t => {
  mode = 'extra'
  const view = await mount(t, GroupTab, { from: '2026-10-17', to: '2026-10-23', ready: true })
  await settle()
  const text = view.host.textContent ?? ''
  assert.equal(view.card('群聊回答量').querySelector('.text-3xl')?.textContent, '54')
  assert.equal(text.includes('999'), false)
  assert.equal(text.includes('10001'), false)
  assert.equal(text.includes('群友1'), false)
})

test('a zero window and a bad payload are different states', async t => {
  mode = 'zero'
  const zero = await mount(t, GroupTab, { from: '2026-10-17', to: '2026-10-23', ready: true })
  await settle()
  assert.match(zero.card('群聊回答量').textContent ?? '', /这个区间内是 0。/)
  assert.match(zero.card('拒答次数').textContent ?? '', /这个区间内是 0。/)
  assert.match(zero.card('接入失败告警').textContent ?? '', /这个区间内是 0。/)
  assert.equal(zero.card('消息量').querySelector('.text-3xl')?.textContent, '250')
  assert.equal(zero.card('群聊回答量').querySelector('.text-3xl'), null)
  assert.equal((zero.host.textContent ?? '').includes('54'), false)
  await zero.unmount()

  mode = 'malformed'
  const bad = await mount(t, GroupTab, { from: '2026-10-17', to: '2026-10-23', ready: true })
  await settle()
  const denied = bad.host.textContent ?? ''
  assert.match(denied, /无法识别的数据/)
  assert.equal(denied.includes('54'), false)
  assert.equal(bad.card('消息量').querySelector('.text-3xl')?.textContent, '250')
  await bad.unmount()
})

test('a failed read can be retried, and the activity cards wait while the counts load', async t => {
  mode = 'error'
  calls.length = 0
  const failed = await mount(t, GroupTab, { from: '2026-10-17', to: '2026-10-23', ready: true })
  await settle()
  assert.match(failed.host.textContent ?? '', /服务暂时不可用/)
  assert.match(failed.card('消息量').textContent ?? '', /服务暂时不可用/)
  mode = 'ok'
  await failed.click('重试')
  await settle()
  assert.equal(failed.card('群聊回答量').querySelector('.text-3xl')?.textContent, '54')
  assert.equal(calls.length >= 2, true)
  await failed.unmount()

  mode = 'hang'
  const loading = await mount(t, GroupTab, { from: '2026-10-17', to: '2026-10-23', ready: true })
  assert.equal(loading.host.querySelector('[data-loading]') !== null, true)
  assert.equal((loading.host.textContent ?? '').includes('还没有写入'), false)
  assert.equal((loading.host.textContent ?? '').includes('54'), false)
  mode = 'ok'
  await act(async () => {
    for (const pending of hangs.splice(0)) pending.resolve(Response.json(pending.url.includes('section=health') ? health : sample))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  assert.equal(loading.card('群聊回答量').querySelector('.text-3xl')?.textContent, '54')
  await loading.unmount()
})

test('the data page opens on 群聊 and leaves the other tabs in the skeleton strip', async t => {
  mode = 'ok'
  win.happyDOM.setURL('http://127.0.0.1:4319/admin?tab=group&range=7')
  const view = await mount(t, DataPage, { now: new Date(ASOF) })
  await settle()
  const selected = [...view.host.querySelectorAll('[role=tab]')].filter(item => item.getAttribute('aria-selected') === 'true')
  assert.deepEqual(selected.map(item => item.textContent), ['群聊'])
  assert.equal(view.host.querySelectorAll('[role=tab]').length, 8)
  assert.equal(view.card('群聊回答量').querySelector('.text-3xl')?.textContent, '54')
  assert.equal(view.card('消息量').querySelector('.text-3xl')?.textContent, '250')
  assert.match(view.host.textContent ?? '', /墨尔本时间/)
  assert.equal((view.host.textContent ?? '').includes('按北京时间'), false)
  await view.click('流量与爬虫')
  assert.match(view.host.textContent ?? '', /来源构成/)
  assert.match(win.location.search, /tab=traffic/)
  await view.unmount()
})
