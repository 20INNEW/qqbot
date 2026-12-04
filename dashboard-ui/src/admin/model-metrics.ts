import { addCalendarDays } from './melbourne-time.ts'
import { toCsv, type MetricsEmpty } from './metrics-client.ts'

/**
 * 「模型与成本」读 `GET /api/admin/metrics?section=model`（#1087）。
 * 金额不在这份响应里，页面也不估算。
 * 校验通过后把 #1087 的 `previous: { from, to }` 和 #1091 包在 `metrics` 里的写法，收成同一种字段。
 */

export type CountCompare = { current: number; previous: number; ratio: number | null }
export type RateCompare = { current: number | null; previous: number | null; points: number | null }

export type GroupModel = {
  provider: string
  model: string
  input: CountCompare
  output: CountCompare
  cacheRead: CountCompare
  cacheWrite: CountCompare
  cacheHit: RateCompare
}

export type WebModel = {
  model: string | null
  input: CountCompare
  output: CountCompare
  turns: CountCompare
}

export type ModelSetting = {
  primary: string
  backup: string[]
  updatedAt: string | null
  source: 'row' | 'default'
}

export type DefaultSide = { primary: string; backup: string[] }
export type GroupSide = { alias: string | null }
export type ChangeItem =
  | { at: string; scope: 'default'; before: DefaultSide; after: DefaultSide }
  | { at: string; scope: 'group'; before: GroupSide; after: GroupSide }

export type ModelCards = {
  tokens?: MetricsEmpty | null
  current?: MetricsEmpty | null
  switches?: MetricsEmpty | null
}

export type ModelMetrics = {
  section: 'model'
  from: string
  to: string
  previousFrom: string
  previousTo: string
  asOf: string
  groupModels: GroupModel[]
  webModels: WebModel[]
  setting: ModelSetting
  changes: { current: number; previous: number; ratio: number | null; items: ChangeItem[] }
  cards?: ModelCards
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const MONEY_KEYS = ['amount', 'usd', 'cents', 'costUsd', 'price'] as const
const ZERO: MetricsEmpty = { kind: 'zero', since: null, issue: null }

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isDay = (value: unknown): value is string => typeof value === 'string' && DAY.test(value)
const isWhen = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value))
const isRatio = (value: unknown): value is number | null => value === null || (typeof value === 'number' && Number.isFinite(value))

/** A displayed name. An email or a long digit run is not a model alias. */
function isPublicName(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= max && !/[\r\n@]/.test(value) && !/^\d{6,}$/.test(value)
}

function moneyOn(value: Record<string, unknown>): boolean {
  return MONEY_KEYS.some(key => key in value && value[key] != null)
}

function hasMoney(root: Record<string, unknown>): boolean {
  const piles = [root, isRecord(root.metrics) ? root.metrics : null]
  return piles.some(pile => isRecord(pile) && (moneyOn(pile) || (isRecord(pile.cost) && moneyOn(pile.cost))))
}

function isCount(value: unknown): value is CountCompare {
  return isRecord(value) && isInt(value.current) && isInt(value.previous) && isRatio(value.ratio)
}

function isRate(value: unknown): value is RateCompare {
  const unit = (item: unknown) => item === null || (typeof item === 'number' && Number.isFinite(item) && item >= 0 && item <= 1)
  return isRecord(value) && unit(value.current) && unit(value.previous) && isRatio(value.points)
}

function isGroupModel(value: unknown): value is GroupModel {
  if (!isRecord(value)) return false
  return isPublicName(value.provider, 80) && isPublicName(value.model, 160)
    && isCount(value.input) && isCount(value.output) && isCount(value.cacheRead) && isCount(value.cacheWrite) && isRate(value.cacheHit)
}

function isWebModel(value: unknown): value is WebModel {
  if (!isRecord(value)) return false
  const modelOk = value.model === null || isPublicName(value.model, 160)
  return modelOk && isCount(value.input) && isCount(value.output) && isCount(value.turns)
}

function isBackup(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 8 && value.every(item => isPublicName(item, 80))
}

function isSetting(value: unknown): value is ModelSetting {
  if (!isRecord(value)) return false
  if (!isPublicName(value.primary, 80) || !isBackup(value.backup)) return false
  if (value.source !== 'row' && value.source !== 'default') return false
  return value.updatedAt === null || isWhen(value.updatedAt)
}

function isDefaultSide(value: unknown): value is DefaultSide {
  return isRecord(value) && isPublicName(value.primary, 80) && isBackup(value.backup)
}

function isGroupSide(value: unknown): value is GroupSide {
  if (!isRecord(value)) return false
  return value.alias === null || isPublicName(value.alias, 80)
}

function isChange(value: unknown): value is ChangeItem {
  if (!isRecord(value) || !isWhen(value.at)) return false
  if (value.scope === 'default') return isDefaultSide(value.before) && isDefaultSide(value.after)
  if (value.scope === 'group') return isGroupSide(value.before) && isGroupSide(value.after)
  return false
}

function cleanChange(item: ChangeItem): ChangeItem {
  if (item.scope === 'group') {
    return { at: item.at, scope: 'group', before: { alias: item.before.alias }, after: { alias: item.after.alias } }
  }
  return {
    at: item.at,
    scope: 'default',
    before: { primary: item.before.primary, backup: [...item.before.backup] },
    after: { primary: item.after.primary, backup: [...item.after.backup] },
  }
}

function isEmptySpec(value: unknown): value is MetricsEmpty {
  if (!isRecord(value)) return false
  if (value.kind !== 'zero' && value.kind !== 'before-recording' && value.kind !== 'source-missing') return false
  if (!(value.since === null || (typeof value.since === 'string' && isDay(value.since)))) return false
  if (!(value.issue === null || (typeof value.issue === 'string' && /^\d{1,6}$/.test(value.issue)))) return false
  return true
}

function readCards(value: unknown): ModelCards | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) return undefined
  const cards: ModelCards = {}
  for (const key of ['tokens', 'current', 'switches'] as const) {
    if (!(key in value)) continue
    const item = value[key]
    if (item === null) cards[key] = null
    else if (isEmptySpec(item)) cards[key] = item
    else return undefined
  }
  return cards
}

function blankSetting(): ModelSetting {
  return { primary: '未设置', backup: [], updatedAt: null, source: 'default' }
}

export function isModelMetrics(value: unknown): value is ModelMetrics {
  if (!isRecord(value) || value.section !== 'model' || hasMoney(value)) return false
  if (!isDay(value.from) || !isDay(value.to) || value.from > value.to || !isWhen(value.asOf)) return false
  let previousFrom = value.previousFrom
  let previousTo = value.previousTo
  if (isRecord(value.previous) && isDay(value.previous.from) && isDay(value.previous.to)) {
    previousFrom = value.previous.from
    previousTo = value.previous.to
  }
  if (!isDay(previousFrom) || !isDay(previousTo) || previousFrom > previousTo) return false
  const body = isRecord(value.metrics) ? value.metrics : value
  const sectionEmpty = isEmptySpec(value.empty) && value.metrics === null
  const groupModels = sectionEmpty ? [] : body.groupModels
  const webModels = sectionEmpty ? [] : body.webModels
  if (!Array.isArray(groupModels) || groupModels.length > 200 || !groupModels.every(isGroupModel)) return false
  if (!Array.isArray(webModels) || webModels.length > 200 || !webModels.every(isWebModel)) return false
  const setting = sectionEmpty ? blankSetting() : body.setting
  if (!isSetting(setting)) return false
  const changes = sectionEmpty ? { current: 0, previous: 0, ratio: null, items: [] } : body.changes
  if (!isRecord(changes) || !isInt(changes.current) || !isInt(changes.previous) || !isRatio(changes.ratio)) return false
  if (!Array.isArray(changes.items) || changes.items.length > 50 || !changes.items.every(isChange)) return false
  const explicit = readCards(isRecord(value.metrics) ? value.metrics.cards : value.cards)
  if ((value.cards !== undefined || (isRecord(value.metrics) && value.metrics.cards !== undefined)) && !explicit) return false
  const cards = sectionEmpty ? { tokens: value.empty as MetricsEmpty, current: value.empty as MetricsEmpty, switches: value.empty as MetricsEmpty } : explicit
  const target = value as Record<string, unknown>
  target.previousFrom = previousFrom
  target.previousTo = previousTo
  target.groupModels = groupModels.map(row => ({ ...row }))
  target.webModels = webModels.map(row => ({ ...row }))
  target.setting = { ...setting, backup: [...setting.backup] }
  target.changes = { current: changes.current, previous: changes.previous, ratio: changes.ratio, items: changes.items.map(item => cleanChange(item)) }
  if (cards) target.cards = cards
  delete target.cost
  return true
}

export function cardEmpty(data: ModelMetrics, key: keyof ModelCards, derived: boolean): MetricsEmpty | null {
  if (data.cards && Object.prototype.hasOwnProperty.call(data.cards, key)) return data.cards[key] ?? null
  return derived ? ZERO : null
}

export function tokensEmpty(data: ModelMetrics): MetricsEmpty | null {
  return cardEmpty(data, 'tokens', data.groupModels.length === 0 && data.webModels.length === 0)
}

export function currentEmpty(data: ModelMetrics): MetricsEmpty | null {
  return cardEmpty(data, 'current', false)
}

export function switchesEmpty(data: ModelMetrics): MetricsEmpty | null {
  return cardEmpty(data, 'switches', data.changes.items.length === 0 && data.changes.current === 0)
}

export function formatCount(value: number): string {
  return value.toLocaleString('zh-CN')
}

export function formatHit(rate: number | null): string {
  if (rate === null) return '—'
  return `${Math.round(rate * 100)}%`
}

function addCounts(rows: CountCompare[]): CountCompare {
  return rows.reduce<CountCompare>((acc, row) => ({
    current: acc.current + row.current,
    previous: acc.previous + row.previous,
    ratio: null,
  }), { current: 0, previous: 0, ratio: null })
}

export function groupTotals(rows: GroupModel[]): { input: CountCompare; output: CountCompare; cacheRead: CountCompare; cacheWrite: CountCompare; total: CountCompare } {
  const input = addCounts(rows.map(row => row.input))
  const output = addCounts(rows.map(row => row.output))
  const cacheRead = addCounts(rows.map(row => row.cacheRead))
  const cacheWrite = addCounts(rows.map(row => row.cacheWrite))
  const total = addCounts([input, output, cacheRead, cacheWrite])
  return { input, output, cacheRead, cacheWrite, total }
}

export function webTotals(rows: WebModel[]): { input: CountCompare; output: CountCompare; turns: CountCompare; total: CountCompare } {
  const input = addCounts(rows.map(row => row.input))
  const output = addCounts(rows.map(row => row.output))
  const turns = addCounts(rows.map(row => row.turns))
  return { input, output, turns, total: addCounts([input, output]) }
}

/** 群聊缓存读取 /（未缓存输入 + 缓存读取）。分母为 0 时没有命中率。 */
export function groupHit(rows: GroupModel[]): { current: number | null; previous: number | null } {
  const totals = groupTotals(rows)
  const rate = (side: 'current' | 'previous') => {
    const denominator = totals.input[side] + totals.cacheRead[side]
    return denominator === 0 ? null : totals.cacheRead[side] / denominator
  }
  return { current: rate('current'), previous: rate('previous') }
}

export function combinedTotals(data: ModelMetrics): CountCompare {
  return addCounts([groupTotals(data.groupModels).total, webTotals(data.webModels).total])
}

export function modelLabel(row: { provider?: string; model: string | null }): string {
  if ('provider' in row && row.provider) return `${row.provider}/${row.model}`
  return row.model ?? '未记录'
}

export function sideLabel(scope: 'default' | 'group', side: DefaultSide | GroupSide): string {
  if (scope === 'group') return (side as GroupSide).alias ?? '未设置'
  const typed = side as DefaultSide
  return typed.backup.length ? `${typed.primary}（备用 ${typed.backup.join('、')}）` : typed.primary
}

export const COST_EMPTY = '等 #716。金额还没有数据源，这里不估算。'

export function modelCostCsv(): string {
  return toCsv(['说明'], [[COST_EMPTY]])
}

function inclusiveDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
}

export function previousWindow(from: string, to: string): { previousFrom: string; previousTo: string } {
  const previousTo = addCalendarDays(from, -1)
  return { previousFrom: addCalendarDays(previousTo, 1 - inclusiveDays(from, to)), previousTo }
}

function compareCount(current: number, previous: number): CountCompare {
  return { current, previous, ratio: previous === 0 ? null : (current - previous) / previous }
}

function hit(cacheRead: number, input: number): number | null {
  const denominator = cacheRead + input
  return denominator === 0 ? null : cacheRead / denominator
}

function compareHit(currentRead: number, currentInput: number, previousRead: number, previousInput: number): RateCompare {
  const current = hit(currentRead, currentInput)
  const previous = hit(previousRead, previousInput)
  return { current, previous, points: current === null || previous === null ? null : current - previous }
}

const SAMPLE_ASOF = '2026-10-23T02:40:00.000Z'

/** 合成样例，只给本地 mock 和测试。数字是假的。 */
export function syntheticModelMetrics(from: string, to: string, asOf = SAMPLE_ASOF): ModelMetrics {
  const previous = previousWindow(from, to)
  return {
    section: 'model',
    from,
    to,
    ...previous,
    asOf,
    groupModels: [
      {
        provider: 'deepseek-official', model: 'deepseek-chat',
        input: compareCount(8000, 5000), output: compareCount(2100, 1500),
        cacheRead: compareCount(24000, 10000), cacheWrite: compareCount(1600, 800),
        cacheHit: compareHit(24000, 8000, 10000, 5000),
      },
      {
        provider: 'openai', model: 'gpt-4.1-mini',
        input: compareCount(900, 0), output: compareCount(400, 0),
        cacheRead: compareCount(100, 0), cacheWrite: compareCount(50, 0),
        cacheHit: compareHit(100, 900, 0, 0),
      },
    ],
    webModels: [
      { model: 'deepseek-chat', input: compareCount(12000, 8000), output: compareCount(3400, 2000), turns: compareCount(40, 28) },
    ],
    setting: { primary: 'deepseek-flash', backup: ['ds41'], updatedAt: '2026-10-20T02:15:00.000Z', source: 'row' },
    changes: {
      current: 2,
      previous: 1,
      ratio: 1,
      items: [
        { at: '2026-10-18T06:00:00.000Z', scope: 'group', before: { alias: 'deepseek-flash' }, after: { alias: 'ds41' } },
        {
          at: '2026-10-20T02:15:00.000Z', scope: 'default',
          before: { primary: 'ds41', backup: [] },
          after: { primary: 'deepseek-flash', backup: ['ds41'] },
        },
      ],
    },
  }
}
