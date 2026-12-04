/** 知识缺口 tab (#1202): the response of `GET /api/admin/knowledge-gaps` and the words the page shows.
 * Topics and 脱敏 sample phrasings only; a topic or sample with an email, an @handle or a long number is hidden on its own
 * (maskGapReport), never the whole response (#1241). */
import { toCsv } from './metrics-client.ts'
// The rule is the server's: one file (src/redaction.ts, #1258), not a copy.
import { looksPrivate } from '../../../src/redaction.ts'
import type { GapChannel } from '../../../src/knowledge-gap/channels.ts'

export { looksPrivate }

export const GAP_STATUS = [['pending', '待补'], ['filled', '已补'], ['ignored', '忽略']] as const
export const GAP_KIND = [['missing_content', '缺内容'], ['retrieval', '检索问题']] as const
export const GAP_CHANNEL = [
  ['search_zero', '搜索零结果'],
  ['web_no_answer', '网页没答上'],
  ['web_partial_miss', '网页部分没答上'],
  ['group_partial_miss', '群里部分没答上'],
  ['group_unanswered', '群里没答上'],
  ['group_reask', '群里追问'],
] as const satisfies readonly (readonly [GapChannel, string])[]
export const GAP_SUGGESTION = [['', '未选'], ['essence', '精华'], ['topic', '话题'], ['faq', 'FAQ']] as const

export type GapStatus = (typeof GAP_STATUS)[number][0]
export type GapKind = (typeof GAP_KIND)[number][0]
export type GapSuggestion = (typeof GAP_SUGGESTION)[number][0]

export type GapItem = {
  id: number; topic: string; samples: string[]; count: number; kind: GapKind
  status: GapStatus; suggestion: GapSuggestion; statusAt: string | null; reappeared: boolean | null
}
export type GapReport = {
  week: string | null; weeks: string[]; asOf: string | null
  metrics: { total: number; pending: number; filled: number; ignored: number; reappeared: number; searches: number | null; zeroResults: number | null; zeroRate: number | null }
  items: GapItem[]
}
export type GapFilter = { kind: '' | GapKind; status: '' | GapStatus; channel: '' | GapChannel }
export const NO_FILTER: GapFilter = { kind: '', status: '', channel: '' }

const label = <T extends string>(list: readonly (readonly [T, string])[], value: T) => list.find(([id]) => id === value)?.[1] ?? value
export const statusLabel = (value: GapStatus) => label(GAP_STATUS, value)
export const kindLabel = (value: GapKind) => label(GAP_KIND, value)
export const suggestionLabel = (value: GapSuggestion) => label(GAP_SUGGESTION, value)

const has = <T extends string>(list: readonly (readonly [T, string])[], value: unknown): value is T => list.some(([id]) => id === value)
const count = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0
const nullable = (value: unknown): value is number | null => value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0)

function isItem(value: unknown): value is GapItem {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return count(v.id) && typeof v.topic === 'string'
    && Array.isArray(v.samples) && v.samples.length <= 3 && v.samples.every(sample => typeof sample === 'string')
    && count(v.count) && has(GAP_KIND, v.kind) && has(GAP_STATUS, v.status) && has(GAP_SUGGESTION, v.suggestion)
    && (v.statusAt === null || typeof v.statusAt === 'string') && (v.reappeared === null || typeof v.reappeared === 'boolean')
}

export function isGapReport(value: unknown): value is GapReport {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  const m = v.metrics as Record<string, unknown> | undefined
  return (v.week === null || typeof v.week === 'string') && Array.isArray(v.weeks) && v.weeks.every(w => typeof w === 'string')
    && (v.asOf === null || typeof v.asOf === 'string') && !!m
    && [m.total, m.pending, m.filled, m.ignored, m.reappeared].every(count) && [m.searches, m.zeroResults, m.zeroRate].every(nullable)
    && Array.isArray(v.items) && v.items.length <= 20 && v.items.every(isItem)
}

export const HIDDEN_TOPIC = '[已隐藏]'

/** What the page and CSV may show: a topic that looks private becomes 「[已隐藏]」, private samples are dropped; the rest is untouched. */
export function maskGapReport(report: GapReport): GapReport {
  return {
    ...report,
    items: report.items.map(item => looksPrivate(item.topic) || item.samples.some(looksPrivate)
      ? { ...item, topic: looksPrivate(item.topic) ? HIDDEN_TOPIC : item.topic, samples: item.samples.filter(sample => !looksPrivate(sample)) }
      : item),
  }
}

export function gapPath(filter: GapFilter): string {
  const params = new URLSearchParams()
  for (const key of ['kind', 'status', 'channel'] as const) if (filter[key]) params.set(key, filter[key])
  const query = params.toString()
  return `/api/admin/knowledge-gaps${query ? `?${query}` : ''}`
}

const percent = (rate: number | null) => rate === null ? '—' : `${(Math.round(rate * 1000) / 10).toFixed(1)}%`

export function gapKpis(report: GapReport): { label: string; value: string; hint: string }[] {
  const m = report.metrics
  return [
    { label: '本周缺口话题', value: String(m.total), hint: `${report.week ?? ''} 起的一周 · 待补 ${m.pending}` },
    { label: '站内搜索零结果率', value: percent(m.zeroRate), hint: m.searches === null ? '这一周的搜索快照还没有' : `${m.zeroResults ?? 0} / ${m.searches} 次搜索` },
    { label: '已补', value: String(m.filled), hint: m.filled ? `下周又出现 ${m.reappeared}` : '补完后下周自动观察' },
    { label: '忽略', value: String(m.ignored), hint: '不打算补的话题' },
  ]
}

export function reappearLabel(item: GapItem): string {
  if (item.status !== 'filled') return ''
  return item.reappeared === null ? '观察中' : item.reappeared ? '下周又出现' : '没再出现'
}

export function gapCsv(report: GapReport): { filename: string; text: string } | null {
  if (!report.week || !report.items.length) return null
  return {
    filename: `知识缺口-${report.week}.csv`,
    text: toCsv(['话题', '样例问法', '次数', '类型', '状态', '建议补法'], report.items.map(i => [i.topic, i.samples.join(' / '), i.count, kindLabel(i.kind), statusLabel(i.status), suggestionLabel(i.suggestion)])),
  }
}
