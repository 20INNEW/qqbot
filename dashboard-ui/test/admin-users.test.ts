/** #1094 用户与留存: counts only, three card states, cohort dashes explain themselves, CSV from the loaded rows. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import {
  activeNote, cohortRows, compareText, kpiRows, leaksIdentifier, melbourneDay, metricsView, parseCohort, parseMetrics,
  parseSnapshot, rangeFor, returnNote, toCsv,
} from '../src/admin/users/users-metrics.ts'

const EMAIL = 'person@example.com'
const QQ = '123456789'
const FROM = '2026-08-01'
const TO = '2026-10-24'

const compared = (value: number, previous: number) => ({
  value, previous, delta: value - previous, ratio: previous === 0 ? null : value / previous,
})
const metricsBody = {
  section: 'users', from: FROM, to: TO, previousFrom: '2026-05-09', previousTo: '2026-07-31',
  asOf: '2026-10-23T02:15:00.000Z', timezone: 'Australia/Melbourne',
  newAccounts: compared(14, 9), activeAccounts: compared(37, 29), deleted: compared(1, 0),
  bindings: { bound: compared(22, 18), accounts: compared(40, 36), rate: { value: 0.55, previous: 0.5, delta: 0.05, ratio: 1.1 } },
  guest: {
    calendar: 'Asia/Shanghai', cleanupDays: 8, limit: 200,
    questions: compared(180, 150), capHits: compared(3, 1),
    days: [{ day: '2026-10-22', questions: 40, capped: false }],
  },
  login: { calendar: 'UTC', cleanupDays: 2, sends: compared(48, 40), days: [{ day: '2026-10-22', sends: 6 }] },
}
const weeks = [
  { week: '2026-08-24', active: null, newAccounts: 3, returnedNextWeek: null },
  { week: '2026-10-05', active: 37, newAccounts: 14, returnedNextWeek: 7 },
  { week: '2026-10-12', active: 22, newAccounts: 4, returnedNextWeek: null },
]
const usageBody = { since: '2026-09-08', weeks, crawlers: { from: FROM, to: TO, items: [] } }
const snapshotBody = {
  asOf: '2026-10-22', since: '2026-10-01',
  days: [{
    day: '2026-10-22', login_page_opens: 20, login_successes: 16, onboarding_done: 4,
    json: {
      login_methods: { code: 30, link: 6 },
      login_failures: { code_wrong: 4, code_expired: 2, send_failed: 1 },
      login_entries: { home_guide: 12, header: 9, quota_exhausted: 5, answer_followup: 3 },
      onboarding: {
        welcome: { view: 18, complete: 14, skip: 2 },
        first_question: { view: 14, complete: 9, skip: 3 },
        bind_qq: { view: 9, complete: 4, skip: 2 },
      },
    },
  }],
}
const zeroCompared = compared(0, 0)
const zeroMetrics = {
  ...metricsBody,
  newAccounts: zeroCompared, activeAccounts: zeroCompared, deleted: zeroCompared,
  bindings: { bound: zeroCompared, accounts: zeroCompared, rate: { value: null, previous: null, delta: null, ratio: null } },
  guest: { ...metricsBody.guest, questions: zeroCompared, capHits: zeroCompared, days: [] },
  login: { ...metricsBody.login, sends: zeroCompared, days: [] },
}

test('Melbourne days stay on the local calendar across the October daylight-saving change', () => {
  assert.equal(melbourneDay(Date.parse('2026-10-03T13:30:00.000Z')), '2026-10-03')
  assert.equal(melbourneDay(Date.parse('2026-10-03T14:30:00.000Z')), '2026-10-04')
  assert.equal(melbourneDay(Date.parse('2026-10-04T13:00:00.000Z')), '2026-10-05')
  assert.deepEqual(rangeFor('7d', '2026-10-24'), { from: '2026-10-18', to: '2026-10-24' })
  assert.equal(compareText(14, 9), '较上一区间 +56%')
  assert.equal(compareText(1, 0), '上一区间是 0')
  assert.match(activeNote(null) ?? '', /记录开始前/)
  assert.match(returnNote(weeks[2]) ?? '', /次周还没过完/)
})

test('a payload with an email or a QQ number is dropped, and the cohort dash is written into the CSV', () => {
  assert.equal(leaksIdentifier(metricsBody), false)
  assert.equal(parseMetrics(metricsBody)?.newAccounts.value, 14)
  assert.equal(parseMetrics({ ...metricsBody, email: EMAIL }), null)
  assert.equal(parseMetrics({ ...metricsBody, qq: QQ }), null)
  assert.equal(parseMetrics({ ...metricsBody, bindings: { ...metricsBody.bindings, note: QQ } }), null)
  assert.equal(parseCohort({ since: '2026-09-08', weeks: [...weeks, { week: '2026-10-19', active: 1, newAccounts: 0, returnedNextWeek: null, user_id: 'abc' }] }, FROM, TO), null)
  const ready = parseMetrics(metricsBody)
  assert.ok(ready)
  assert.equal(metricsView(ready).kind, 'ready')
  assert.equal(metricsView(parseMetrics({ ...metricsBody, newAccounts: compared(0, 4) })!).kind, 'ready')
  assert.equal(metricsView(parseMetrics(zeroMetrics)!).kind, 'zero')
  assert.equal(parseSnapshot({ available: false }).kind, 'missing')
  assert.equal(parseSnapshot(snapshotBody).kind, 'ready')
  const nightly = parseSnapshot({
    timeZone: 'Australia/Melbourne', from: FROM, to: TO, asOf: '2026-10-23',
    items: [
      { period: 'day', day: '2026-10-22', login_page_opens: 7, login_successes: 5, onboarding_welcome: 2, onboarding_first_question: 1, onboarding_bind_qq: 1, json: {} },
      { period: 'day', day: '2026-10-23', login_page_opens: 3, login_successes: 1, onboarding_welcome: 1, onboarding_first_question: 0, onboarding_bind_qq: 0, json: {} },
    ],
  })
  assert.equal(nightly.kind, 'ready')
  if (nightly.kind === 'ready') {
    assert.equal(nightly.asOf, '2026-10-23')
    assert.equal(nightly.login.pageOpens, 10)
    assert.equal(nightly.login.successes, 6)
    assert.equal(nightly.onboarding.steps[0]?.completed, 3)
    assert.equal(nightly.onboarding.steps[0]?.viewed, null)
    assert.equal(nightly.onboarding.steps[0]?.skipped, null)
    assert.equal(nightly.onboarding.done, 0)
  }
  const csv = toCsv(cohortRows(parseCohort(usageBody, FROM, TO)!.weeks))
  assert.match(csv, /记录开始前，这一周没有活跃数/)
  assert.match(csv, /次周还没过完，回访还不能算/)
  assert.equal(csv.includes(EMAIL), false)
  assert.equal(csv.includes(QQ), false)
  assert.match(toCsv(kpiRows(ready)), /新账号,14,9/)
})

test('用户与留存 sits in the data page, and 模型 still hides the discussion chrome', () => {
  const app = readFileSync(new URL('../src/AdminApp.tsx', import.meta.url), 'utf8')
  const page = readFileSync(new URL('../src/admin/DataPage.tsx', import.meta.url), 'utf8')
  const nav = app.slice(app.indexOf("...(admin ? ["), app.indexOf('] : [])'))
  assert.match(nav, /\['data', '数据'/)
  assert.equal(app.includes("tab === 'data' ? <DataPage"), true)
  assert.equal(app.includes("tab !== 'feedback' && tab !== 'models'"), true)
  assert.match(page, /selection\.tab === 'users'[\s\S]*<UsersTab/)
})

const win = new Window({ url: `http://127.0.0.1:4319/admin?tab=users&range=custom&from=${FROM}&to=${TO}` })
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

type Mode = 'ok' | 'loading' | 'retry' | 'snapshot-missing' | 'before' | 'zero' | 'poison'
let mode: Mode = 'ok'
let metricsHits = 0
let releaseLoading: (() => void) | undefined
const calls: string[] = []
const blobs: Blob[] = []
g.fetch = (async (url: string) => {
  const href = String(url)
  calls.push(href)
  if (href.includes('/api/admin/metrics')) {
    metricsHits += 1
    if (mode === 'loading') await new Promise<void>(resolve => { releaseLoading = resolve })
    if (mode === 'retry' && metricsHits === 1) return Response.json({ error: 'nope' }, { status: 500 })
    if (mode === 'poison') return Response.json({ ...metricsBody, email: EMAIL, qq: QQ })
    if (mode === 'zero') return Response.json(zeroMetrics)
    return Response.json(metricsBody)
  }
  if (href.includes('/api/usage-stats')) {
    if (mode === 'before') return Response.json({ since: null, weeks: [] })
    return Response.json(usageBody)
  }
  if (href.includes('/api/admin/analytics-snapshot')) {
    if (mode === 'snapshot-missing') return Response.json({ error: 'missing' }, { status: 404 })
    return Response.json(snapshotBody)
  }
  return Response.json({ error: '未登录' }, { status: 401 })
}) as typeof fetch
URL.createObjectURL = ((blob: Blob) => { blobs.push(blob); return 'blob:users' }) as typeof URL.createObjectURL
URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { UsersTab } = await vite.ssrLoadModule('/src/admin/users/UsersTab.tsx') as { UsersTab: (props: { from: string; to: string }) => unknown }
after(() => vite.close())

async function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(UsersTab, { from: FROM, to: TO })) })
  return {
    host,
    text: () => host.textContent ?? '',
    async click(label: string, card?: string) {
      const scope = card ? host.querySelector(`[data-card="${card}"]`) : host
      const button = [...(scope?.querySelectorAll('button') ?? [])].find(node => node.textContent === label)
      assert.ok(button, label)
      await act(async () => { button.click() })
    },
    async unmount() { await act(async () => { root.unmount() }); host.remove() },
  }
}

function assertNoIdentity(text: string) {
  assert.equal(text.includes(EMAIL), false)
  assert.equal(text.includes(QQ), false)
  assert.equal(/@/.test(text), false)
}

test('loaded cards show counts, explain both dashes, and export that text', async () => {
  mode = 'ok'
  metricsHits = 0
  calls.length = 0
  blobs.length = 0
  const view = await mount()
  try {
    const text = view.text()
    assert.match(text, /按周回访/)
    assert.match(text, /新账号/)
    assert.match(text, /14/)
    assert.match(text, /55%/)
    assert.match(text, /较上一区间 \+56%/)
    assert.match(text, /记录开始前，这一周没有活跃数/)
    assert.match(text, /次周还没过完，回访还不能算/)
    assert.match(text, /验证码/)
    assert.match(text, /邮件没发出去/)
    assert.match(text, /首页引导/)
    assert.match(text, /认识/)
    assert.match(text, /数据截至/)
    assert.match(text, /墨尔本/)
    assertNoIdentity(text)
    assert.equal(view.host.innerHTML.includes('hidden sm:table-cell'), true)
    assert.ok(calls.some(url => url.includes('section=users') && url.includes(`from=${FROM}`) && url.includes(`to=${TO}`)))
    await view.click('导出', '按周回访')
    assert.equal(blobs.length, 1)
    const csv = await blobs[0].text()
    assert.match(csv, /次周还没过完，回访还不能算/)
    assert.match(csv, /记录开始前/)
    assertNoIdentity(csv)
  } finally { await view.unmount() }
})

test('a failed card retries on its own, and a poisoned body is not shown', async () => {
  mode = 'retry'
  metricsHits = 0
  const view = await mount()
  try {
    assert.match(view.text(), /重试/)
    assert.match(view.text(), /服务暂时不可用/)
    mode = 'ok'
    await view.click('重试', '账号')
    assert.match(view.text(), /较上一区间 \+56%/)
  } finally { await view.unmount() }

  mode = 'poison'
  const poisoned = await mount()
  try {
    assert.match(poisoned.text(), /无法识别的数据/)
    assertNoIdentity(poisoned.text())
  } finally { await poisoned.unmount() }
})

test('loading, a zero range, the pre-launch copy, and a missing snapshot are different states', async () => {
  mode = 'loading'
  const loading = await mount()
  try {
    assert.equal(loading.host.querySelectorAll('[data-slot="skeleton"]').length > 0, true)
    assert.equal(loading.text().includes('较上一区间 +56%'), false)
    await act(async () => {
      releaseLoading?.()
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    assert.match(loading.text(), /较上一区间 \+56%/)
  } finally { await loading.unmount() }

  mode = 'zero'
  const zero = await mount()
  try { assert.match(zero.host.querySelector('[data-card="账号"]')?.textContent ?? '', /这个区间里是 0/) }
  finally { await zero.unmount() }

  mode = 'before'
  const before = await mount()
  try {
    assert.match(before.host.querySelector('[data-card="按周回访"]')?.textContent ?? '', /功能上线前没有记录/)
    assert.match(before.host.querySelector('[data-card="账号"]')?.textContent ?? '', /较上一区间 \+56%/)
  } finally { await before.unmount() }

  mode = 'snapshot-missing'
  const missing = await mount()
  try {
    const login = missing.host.querySelector('[data-card="登录"]')?.textContent ?? ''
    const guide = missing.host.querySelector('[data-card="新人引导"]')?.textContent ?? ''
    assert.match(login, /数据源还没有写入（#1092）/)
    assert.match(guide, /数据源还没有写入（#1092）/)
    assert.match(missing.text(), /新账号/)
    assertNoIdentity(missing.text())
  } finally { await missing.unmount() }
})
