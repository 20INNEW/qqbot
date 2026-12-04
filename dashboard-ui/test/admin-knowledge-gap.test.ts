/** Admin data page, 知识缺口 tab (#1202): filters, persisted status, empty/error states, and nothing private on the page. */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { csvCell } from '../src/admin/metrics-client.ts'
import { gapCsv, gapKpis, gapPath, isGapReport, looksPrivate, maskGapReport, reappearLabel, type GapItem, type GapReport } from '../src/admin/gap-metrics.ts'

const AS_OF = '2026-10-27T01:00:00.000Z'
let nextId = 1
const item = (topic: string, over: Partial<GapItem> = {}): GapItem => ({
  id: nextId++, topic, samples: [`${topic}怎么弄`], count: 5, kind: 'missing_content', status: 'pending', suggestion: '', statusAt: null, reappeared: null, ...over,
})
const report = (items: GapItem[], over: Partial<GapReport['metrics']> = {}): GapReport => ({
  week: '2026-10-19', weeks: ['2026-10-19'], asOf: AS_OF,
  metrics: { total: items.length, pending: items.filter(i => i.status === 'pending').length, filled: items.filter(i => i.status === 'filled').length, ignored: items.filter(i => i.status === 'ignored').length, reappeared: 0, searches: 40, zeroResults: 10, zeroRate: 0.25, ...over },
  items,
})

test('redaction follow-up (#1246): 艾特 in a normal topic stays, capital digits and 点com mixes are masked', () => {
  for (const ok of ['艾特全体成员怎么用', '怎么艾特机器人', '阿特金森是谁', '壹贰叁']) {
    assert.equal(maskGapReport(report([item(ok, { samples: [ok] })])).items[0]!.topic, ok, ok)
  }
  for (const bad of ['demo艾特example点com', 'demo 阿特 example.com', 'demo at example 点com', '号码 壹叁捌零零壹叁捌零零零', '玖捌柒陆伍']) {
    assert.equal(looksPrivate(bad), true, bad)
    assert.equal(maskGapReport(report([item(bad)])).items[0]!.topic, '[已隐藏]', bad)
  }
})

test('the report guard checks the shape only; a private topic or sample is masked on its own item', () => {
  assert.equal(isGapReport(report([item('面经')])), true)
  // Invented examples of every spelling the server also drops (#1214 redactTerm rules); a leading @ is the #1241 case.
  for (const bad of ['@someone 怎么联系', '打 138.0013.8000 找我', '电话１３８００１３８０００', '写信 test＠example.com', '发到 someone at example dot com', '微信号 demo_wx_2026 加我', '1 2 3 4 5 6', 'a@b.com', '写信 demo艾特example点com', '号码 一三八零零一三八零零零', '2026-10-27 打 138.0013.8000']) {
    const ok = item('面经')
    const badTopic = item(bad)
    const badSample = item('简历', { samples: ['简历怎么写', bad] })
    const r = report([ok, badTopic, badSample])
    assert.equal(isGapReport(r), true, bad)
    const masked = maskGapReport(r)
    assert.deepEqual(masked.items[0], ok, bad)
    assert.equal(masked.items[1]!.topic, '[已隐藏]', bad)
    assert.deepEqual(masked.items[1]!.samples, [`${bad}怎么弄`].filter(s => !s.includes(bad)), bad)
    assert.deepEqual(masked.items[2]!.samples, ['简历怎么写'], bad)
    assert.equal(masked.items[2]!.topic, '简历', bad)
    assert.deepEqual(masked.metrics, r.metrics)
    assert.ok(gapCsv(masked), bad)
    assert.equal(/@|\d{5,}|example|demo_wx/.test(gapCsv(masked)!.text), false, bad)
  }
  assert.equal(isGapReport(report([item('面经', { samples: ['2026 年校招', 'wxpython 怎么装'] })])), true)
  for (const dated of ['2026-10-27 校招时间线', '2026年10月27日 面经', '10月27日 笔试']) assert.equal(maskGapReport(report([item(dated, { samples: [dated] })])).items[0]!.topic, dated, dated)
  assert.equal(isGapReport(report([item('面经', { samples: ['a', 'b', 'c', 'd'] })])), false)
  assert.equal(isGapReport(report([item('面经', { status: 'done' as never })])), false)
  assert.equal(isGapReport(report(Array.from({ length: 21 }, (_, i) => item(`话题${i}`)))), false)
  assert.equal(isGapReport({ week: null }), false)
})

test('metrics, filter path, reappear note and CSV', () => {
  const r = report([item('a', { status: 'filled', reappeared: true }), item('b')], { reappeared: 1 })
  const kpis = gapKpis(r)
  assert.deepEqual(kpis.map(k => k.value), ['2', '25.0%', '1', '0'])
  assert.match(kpis[1]!.hint, /10 \/ 40/)
  assert.match(kpis[2]!.hint, /下周又出现 1/)
  assert.equal(gapKpis(report([item('a')], { searches: null, zeroResults: null, zeroRate: null }))[1]!.value, '—')
  assert.equal(gapPath({ kind: '', status: '', channel: '' }), '/api/admin/knowledge-gaps')
  assert.equal(gapPath({ kind: 'retrieval', status: 'filled', channel: '' }), '/api/admin/knowledge-gaps?kind=retrieval&status=filled')
  assert.equal(gapPath({ kind: '', status: '', channel: 'web_partial_miss' }), '/api/admin/knowledge-gaps?channel=web_partial_miss')
  assert.equal(reappearLabel(item('x')), '')
  assert.deepEqual(['filled'].map(status => [null, true, false].map(reappeared => reappearLabel(item('x', { status: status as never, reappeared })))), [['观察中', '下周又出现', '没再出现']])
  assert.equal(gapCsv(report([])), null)
  assert.match(gapCsv(r)?.text ?? '', /话题,样例问法,次数,类型,状态,建议补法/)
})

test('CSV cells that a spreadsheet would run as a formula are quoted with a leading apostrophe', () => {
  for (const lead of ['=', '+', '-', '@', '\t', '\r']) {
    const text = gapCsv(report([item(`${lead}SUM(1+1)`, { samples: [`${lead}cmd`] })]))?.text ?? ''
    assert.ok(text.includes(`'${lead}SUM(1+1)`), JSON.stringify(lead))
    assert.ok(text.includes(`'${lead}cmd`), JSON.stringify(lead))
  }
  const plain = gapCsv(report([item('面经', { count: 3 })]))?.text ?? ''
  assert.match(plain, /面经,面经怎么弄,3,缺内容,待补,未选/)
  assert.equal(csvCell(-3), '-3', 'numbers stay numbers')
  assert.equal(csvCell('a=b'), 'a=b')
  assert.equal(csvCell('=1,2'), '"\'=1,2"')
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
for (const name of ['HTMLFormElement', 'HTMLSelectElement', 'HTMLInputElement', 'HTMLButtonElement', 'PointerEvent', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'SVGElement', 'ShadowRoot']) install(name, (win as unknown as Record<string, unknown>)[name])
install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
Object.assign(win.HTMLElement.prototype, { scrollIntoView() {}, hasPointerCapture: () => false, setPointerCapture() {}, releasePointerCapture() {} })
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


let rows: GapItem[] = []
let failing = false
const calls: string[] = []
const posts: Record<string, unknown>[] = []

g.fetch = (async (url: string, init?: RequestInit) => {
  const target = new URL(String(url), 'http://127.0.0.1')
  calls.push(`${init?.method ?? 'GET'} ${target.pathname}${target.search}`)
  if (target.pathname === '/api/admin/knowledge-gaps') {
    if (failing) return Response.json({ error: '知识缺口暂不可用' }, { status: 503 })
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { id: number; status?: GapItem['status']; suggestion?: GapItem['suggestion'] }
      posts.push(body)
      const row = rows.find(r => r.id === body.id)
      if (row) Object.assign(row, body.status ? { status: body.status } : {}, body.suggestion !== undefined ? { suggestion: body.suggestion } : {})
    }
    const p = target.searchParams
    const shown = rows.filter(r => (!p.get('kind') || r.kind === p.get('kind')) && (!p.get('status') || r.status === p.get('status')) && (!p.get('channel') || false))
    return Response.json(report(shown, { total: rows.length, pending: rows.filter(r => r.status === 'pending').length, filled: rows.filter(r => r.status === 'filled').length, ignored: rows.filter(r => r.status === 'ignored').length }))
  }
  return Response.json({ error: 'nope' }, { status: 404 })
}) as typeof fetch

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  cacheDir: mkdtempSync(path.join(tmpdir(), 'admin-gap-vite-')),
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
after(() => vite.close())


function tab(host: HTMLElement, label: string) {
  const found = [...host.querySelectorAll('button')].find(node => node.textContent === label)
  assert.ok(found, label)
  return found
}

async function mount() {
  win.happyDOM.setURL('http://127.0.0.1:4319/admin?tab=content&range=7')
  calls.length = 0
  posts.length = 0
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(DataPage, { now: NOW })) })
  await act(async () => { tab(host, '知识缺口').click() })
  return { host, async unmount() { await act(async () => { root.unmount() }); host.remove() } }
}

/** Open a Radix select by its aria-label and pick an option by its text. */
async function choose(host: HTMLElement, label: string, option: string) {
  const trigger = host.querySelector(`[aria-label="${label}"]`)
  assert.ok(trigger, label)
  await act(async () => {
    trigger.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false, pointerType: 'mouse' }))
  })
  const found = [...document.querySelectorAll('[role="option"]')].find(node => node.textContent?.includes(option))
  assert.ok(found, option)
  await act(async () => {
    found.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    ;(found as HTMLElement).click()
  })
}

test('the tab shows the week, the top rows and no private text; the zero-word card is one tab away', async () => {
  failing = false
  rows = [item('面经', { count: 14 }), item('实习内推', { count: 9, kind: 'retrieval' }), item('简历', { count: 3, status: 'filled', suggestion: 'faq', reappeared: false })]
  const view = await mount()
  try {
    const card = view.host.querySelector('[data-card=gaps]')
    assert.ok(card)
    const text = card.textContent ?? ''
    assert.match(text, /本周缺口话题/)
    assert.match(text, /25\.0%/)
    assert.match(text, /面经/)
    assert.match(text, /没再出现/)
    assert.equal([...card.querySelectorAll('td')].some(td => /@|\d{5,}/.test(td.textContent ?? '')), false)
    assert.equal(text.includes('@'), false)
    assert.equal(card.querySelectorAll('tbody tr').length, 3)
    assert.equal(card.getAttribute('data-tone'), 'ready')
    assert.ok(card.querySelector('[aria-label="导出知识缺口"]'))
    assert.equal(view.host.querySelector('[data-card=search]'), null)
    await act(async () => { tab(view.host, '零结果词').click() })
    assert.ok(view.host.querySelector('[data-card=search]'))
    assert.equal(view.host.querySelector('[data-card=gaps]'), null)
  } finally { await view.unmount() }
})

test('page shows masked text for (at) emails, 艾特163 emails and 。-separated numbers (#1203)', async () => {
  failing = false
  const bad = ['写信 demo(at)example.com', '写信 demo(at)example。com', '联系 demo艾特163', '号码 138。0013。8000']
  rows = [...bad.map(topic => item(topic, { samples: [topic] })), item('实习内推', { count: 9 })]
  const view = await mount()
  try {
    const card = view.host.querySelector('[data-card=gaps]')
    assert.equal(card?.querySelectorAll('tbody tr').length, 5)
    const text = card?.textContent ?? ''
    assert.match(text, /实习内推/)
    assert.equal((text.match(/\[已隐藏\]/g) ?? []).length >= 4, true)
    for (const leak of ['demo', 'example', '163', '0013', '8000']) assert.equal(text.includes(leak), false, leak)
  } finally { await view.unmount() }
})

test('a topic starting with @ hides only that topic: the other rows, KPIs and the export button stay', async () => {
  failing = false
  rows = [item('@demo_user 面经', { samples: ['@demo_user 怎么弄'] }), item('实习内推', { count: 9 })]
  const view = await mount()
  try {
    const card = view.host.querySelector('[data-card=gaps]')
    assert.equal(card?.getAttribute('data-tone'), 'ready')
    assert.equal(card?.querySelectorAll('tbody tr').length, 2)
    assert.match(card?.textContent ?? '', /实习内推/)
    assert.match(card?.textContent ?? '', /\[已隐藏\]/)
    assert.equal((card?.textContent ?? '').includes('@'), false)
    assert.ok(card?.querySelector('[aria-label="导出知识缺口"]'))
  } finally { await view.unmount() }
})

test('filters go to the request, and a status change is posted, saved, and still there on the next read', async () => {
  failing = false
  rows = [item('面经', { count: 14 }), item('实习内推', { count: 9, kind: 'retrieval' })]
  const view = await mount()
  try {
    await choose(view.host, '类型', '检索问题')
    assert.ok(calls.includes('GET /api/admin/knowledge-gaps?kind=retrieval'), calls.join('|'))
    assert.deepEqual([...view.host.querySelectorAll('[data-gap-row]')].map(r => r.getAttribute('data-gap-row')), [String(rows[1]!.id)])
    await choose(view.host, '类型', '全部')
    await choose(view.host, '渠道', '网页部分没答上')
    assert.ok(calls.includes('GET /api/admin/knowledge-gaps?channel=web_partial_miss'), calls.join('|'))
    await choose(view.host, '渠道', '全部')
    await choose(view.host, '面经 的状态', '已补')
    assert.deepEqual(posts, [{ week: '2026-10-19', id: rows[0]!.id, status: 'filled' }])
    await choose(view.host, '面经 的建议补法', '精华')
    assert.deepEqual(posts.at(-1), { week: '2026-10-19', id: rows[0]!.id, suggestion: 'essence' })
    assert.equal(rows[0]?.status, 'filled')
  } finally { await view.unmount() }
  const again = await mount()
  try {
    const row = again.host.querySelector(`[data-gap-row="${rows[0]!.id}"]`)
    assert.match(row?.textContent ?? '', /已补/)
    assert.match(row?.textContent ?? '', /精华/)
    assert.match(row?.textContent ?? '', /观察中/)
  } finally { await again.unmount() }
})

test('an empty pool, a filter with no match, and a failed load each say so, and the failure retries', async () => {
  failing = false
  rows = []
  const empty = await mount()
  try {
    const card = empty.host.querySelector('[data-card=gaps]')
    assert.equal(card?.getAttribute('data-tone'), 'zero')
    assert.match(card?.textContent ?? '', /暂无信号（可能未接入）/)
    assert.doesNotMatch(card?.textContent ?? '', /输入为 0/)
    assert.equal(card?.querySelector('table'), null)
  } finally { await empty.unmount() }

  rows = [item('面经')]
  const none = await mount()
  try {
    await choose(none.host, '状态', '忽略')
    assert.match(none.host.querySelector('[data-card=gaps]')?.textContent ?? '', /这组筛选下没有话题/)
    assert.ok(none.host.querySelector('[aria-label="状态"]'), 'the filters stay so the choice can be undone')
  } finally { await none.unmount() }

  failing = true
  const broken = await mount()
  try {
    const card = broken.host.querySelector('[data-card=gaps]')
    assert.equal(card?.getAttribute('data-tone'), 'error')
    assert.match(card?.textContent ?? '', /HTTP 503/)
    failing = false
    await act(async () => { [...card!.querySelectorAll('button')].find(b => b.textContent === '重试')!.click() })
    assert.equal(broken.host.querySelector('[data-card=gaps]')?.getAttribute('data-tone'), 'ready')
    assert.match(broken.host.textContent ?? '', /面经/)
  } finally { await broken.unmount() }
})
