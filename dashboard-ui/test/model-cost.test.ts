/** 「模型与成本」(#1097): three card states, CSV, and no estimated amounts. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import {
  COST_EMPTY, formatHit, groupHit, groupTotals, isModelMetrics, modelCostCsv, previousWindow, syntheticModelMetrics, webTotals,
  type ModelMetrics,
} from '../src/admin/model-metrics.ts'

const FROM = '2026-10-17'
const TO = '2026-10-23'
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
const sample = () => syntheticModelMetrics(FROM, TO)

test('group cache hit, the wire shape, and a price field', () => {
  const data = sample()
  assert.equal(isModelMetrics(data), true)
  assert.equal(formatHit(groupHit(data.groupModels).current), '73%')
  assert.equal(groupTotals(data.groupModels).total.current, 37150)
  assert.equal(webTotals(data.webModels).total.current, 15400)
  assert.equal(previousWindow(FROM, TO).previousFrom, '2026-10-10')
  assert.equal(previousWindow(FROM, TO).previousTo, '2026-10-16')
  const nested = sample()
  const wrapped = {
    section: 'model', from: nested.from, to: nested.to, asOf: nested.asOf, empty: null,
    previous: { from: nested.previousFrom, to: nested.previousTo },
    groupModels: nested.groupModels, webModels: nested.webModels, setting: nested.setting, changes: nested.changes,
  }
  assert.equal(isModelMetrics(wrapped), true)
  assert.equal(wrapped.previousFrom, '2026-10-10')
  const priced = sample() as ModelMetrics & { cost?: { amount: number } }
  priced.cost = { amount: 88.5 }
  assert.equal(isModelMetrics(priced), false)
  const emailed = sample()
  emailed.setting.primary = 'person@example.com'
  assert.equal(isModelMetrics(emailed), false)
  const leaked = sample()
  Object.assign(leaked.changes.items[0], { groupId: '123456789', actor: 'person@example.com' })
  assert.equal(isModelMetrics(leaked), true)
  assert.equal(JSON.stringify(leaked.changes).includes('123456789'), false)
  assert.equal(JSON.stringify(leaked).includes('person@example.com'), false)
  assert.equal(modelCostCsv().includes('¥'), false)
  assert.equal(modelCostCsv().includes('$'), false)
  assert.match(modelCostCsv(), new RegExp(COST_EMPTY))
})

test('the model tab is mounted from the data page and does not estimate a price', () => {
  const page = read('../src/admin/DataPage.tsx')
  const tab = read('../src/admin/ModelCostTab.tsx')
  const metrics = read('../src/admin/model-metrics.ts')
  assert.match(page, /selection\.tab === 'model'[\s\S]*<ModelCostTab/)
  assert.match(tab, /<th className="data-col-source">来源<\/th>/)
  assert.match(tab, /<td className="data-col-source">\{row\.surface\}<\/td>/)
  assert.match(tab, /<td className="data-num">\{formatCount\(row\.total\)\}<\/td>/)
  assert.match(tab, /<td className="data-num">\{row\.hit\}<\/td>/)
  assert.match(read('../src/app.css'), /\.data-table th,\n\.data-table \.data-num,\n\.data-col-source \{ white-space: nowrap; overflow-wrap: normal; \}/)
  assert.match(tab, /\{COST_EMPTY\}/)
  assert.match(metrics, /等 #716。金额还没有数据源，这里不估算。/)
  for (const source of [page, tab, metrics]) {
    assert.equal(source.includes('token-usage'), false)
    assert.equal(source.includes('¥'), false)
    assert.equal(source.includes('USD'), false)
  }
})

const win = new Window({ url: 'http://127.0.0.1:4319/admin?tab=model&range=7' })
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

type Mode = 'ok' | 'hold' | 'error' | 'empty' | 'priced' | 'leak'
let mode: Mode = 'ok'
let releaseHold = () => {}
let hold = Promise.resolve()
const calls: string[] = []
const saved: { name: string; blob: Blob }[] = []
URL.createObjectURL = (blob: Blob) => { saved.push({ name: '', blob }); return 'blob:model-cost' }
URL.revokeObjectURL = () => {}
HTMLAnchorElement.prototype.click = function click() {
  const last = saved.at(-1)
  if (last) last.name = this.download
}

g.fetch = (async (url: string) => {
  const current = mode
  const target = new URL(String(url), 'http://127.0.0.1')
  calls.push(target.pathname + target.search)
  if (current === 'hold') {
    await hold
    return Response.json(sample())
  }
  if (current === 'error') return Response.json({ error: 'nope' }, { status: 500 })
  if (current === 'empty') {
    const body = sample()
    body.groupModels = []
    body.webModels = []
    body.changes = { current: 0, previous: 0, ratio: null, items: [] }
    body.cards = {
      tokens: { kind: 'zero', since: null, issue: null },
      current: { kind: 'before-recording', since: null, issue: null },
      switches: { kind: 'source-missing', since: null, issue: '716' },
    }
    return Response.json(body)
  }
  if (current === 'priced') {
    const body = sample() as ModelMetrics & { cost: { amount: number } }
    body.cost = { amount: 88.5 }
    body.webModels[0].input = { ...body.webModels[0].input, current: 424242 }
    return Response.json(body)
  }
  if (current === 'leak') {
    const body = sample()
    Object.assign(body.changes.items[0], { groupId: '123456789', actor: 'person@example.com' })
    return Response.json(body)
  }
  return Response.json(sample())
}) as typeof fetch

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  cacheDir: mkdtempSync(path.join(tmpdir(), 'model-cost-vite-')),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { ModelCostTab } = await vite.ssrLoadModule('/src/admin/ModelCostTab.tsx') as { ModelCostTab: (props: { from: string; to: string; ready: boolean }) => unknown }
after(() => vite.close())

async function flush() {
  for (let i = 0; i < 15; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function button(host: HTMLElement, label: string) {
  const found = [...host.querySelectorAll('button')].find(node => node.textContent === label || node.getAttribute('aria-label') === label)
  assert.ok(found, label)
  return found
}

async function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(ModelCostTab, { from: FROM, to: TO, ready: true })) })
  await flush()
  return {
    host,
    async click(label: string) { await act(async () => { button(host, label).click() }) },
    async unmount() { await act(async () => { root.unmount() }); host.remove() },
  }
}

test('loading, error and empty are separate, and a price never renders', async () => {
  mode = 'hold'
  hold = new Promise(resolve => { releaseHold = resolve })
  calls.length = 0
  const loading = await mount()
  try {
    assert.ok(loading.host.querySelector('[data-slot=skeleton]'))
    assert.match(loading.host.textContent ?? '', /等 #716/)
    assert.equal((loading.host.textContent ?? '').includes('deepseek-chat'), false)
    assert.match(calls[0] ?? '', /\/api\/admin\/metrics\?section=model&from=2026-10-17&to=2026-10-23/)
  } finally {
    await loading.unmount()
    releaseHold()
    await flush()
  }

  mode = 'error'
  const failed = await mount()
  try {
    assert.match(failed.host.textContent ?? '', /服务暂时不可用（HTTP 500）/)
    assert.match(failed.host.textContent ?? '', /等 #716/)
    const before = calls.length
    await failed.click('重试')
    await flush()
    assert.equal(calls.length > before, true)
  } finally { await failed.unmount() }

  mode = 'empty'
  const empty = await mount()
  try {
    const text = empty.host.textContent ?? ''
    assert.match(text, /这个区间内是 0。/)
    assert.match(text, /功能上线前没有记录。/)
    assert.match(text, /数据源还没有写入（#716）。/)
    assert.match(text, /等 #716。金额还没有数据源，这里不估算。/)
    assert.equal(text.includes('deepseek-chat'), false)
  } finally { await empty.unmount() }

  mode = 'priced'
  const priced = await mount()
  try {
    const text = priced.host.textContent ?? ''
    assert.match(text, /无法识别的数据/)
    assert.match(text, /等 #716/)
    assert.equal(text.includes('88.5'), false)
    assert.equal(text.includes('424242'), false)
    assert.equal(text.includes('¥'), false)
  } finally { await priced.unmount() }
})

test('a loaded tab exports CSV and does not show a group number or an email', async () => {
  mode = 'ok'
  saved.length = 0
  const view = await mount()
  try {
    const text = view.host.textContent ?? ''
    assert.match(text, /73%/)
    assert.match(text, /deepseek-official\/deepseek-chat/)
    // #1120: 「来源」stays one word wide at 390. The model id is what wraps.
    const tokenTable = [...view.host.querySelectorAll('table')].find(node => node.querySelector('th')?.textContent === '模型')
    const sourceCells = [...tokenTable?.querySelectorAll('.data-col-source') ?? []]
    assert.deepEqual(sourceCells.map(cell => cell.textContent), ['来源', '网页', '群聊', '群聊'])
    const numberCells = [...tokenTable?.querySelectorAll('td.data-num') ?? []].map(cell => cell.textContent)
    assert.ok(numberCells.includes('15,400'), `expected an unsplit total, got ${numberCells.join('|')}`)
    assert.ok(numberCells.includes('75%'))
    assert.match(text, /deepseek-flash/)
    assert.match(text, /备用 ds41/)
    assert.match(text, /群设置/)
    assert.match(text, /默认模型/)
    assert.equal(text.includes('123456789'), false)
    await view.click('导出各模型 token')
    await view.click('导出网页端与群聊')
    await view.click('导出当前模型')
    await view.click('导出切换记录')
    await view.click('导出金额')
    assert.deepEqual(saved.map(file => file.name), [
      `各模型 token-${FROM}-${TO}.csv`,
      `网页端与群聊-${FROM}-${TO}.csv`,
      `当前模型-${FROM}-${TO}.csv`,
      `切换记录-${FROM}-${TO}.csv`,
      `金额-${FROM}-${TO}.csv`,
    ])
    const tokens = await saved[0].blob.text()
    const surfaces = await saved[1].blob.text()
    const switches = await saved[3].blob.text()
    const cost = await saved[4].blob.text()
    assert.match(tokens, /群聊,deepseek-official,deepseek-chat,8000,2100,24000,1600,—,35700,75%/)
    assert.match(tokens, /网页,,deepseek-chat,12000,3400,—,—,40,15400,—,10000/)
    assert.match(surfaces, /网页,12000,3400,—,—,15400,10000/)
    assert.match(surfaces, /群聊,8900,2500,24100,1650,37150,17300/)
    assert.match(switches, /默认模型/)
    assert.match(switches, /群设置/)
    assert.equal(switches.includes('123456789'), false)
    assert.equal(cost, modelCostCsv().replace(/^\uFEFF/, ''))
    assert.equal(cost.includes('88'), false)
  } finally { await view.unmount() }

  mode = 'leak'
  const leak = await mount()
  try {
    const text = leak.host.textContent ?? ''
    assert.match(text, /群设置/)
    assert.equal(text.includes('123456789'), false)
    assert.equal(text.includes('person@example.com'), false)
  } finally { await leak.unmount() }
})
