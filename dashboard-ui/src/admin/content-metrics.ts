// Content tab of the admin data page (#1095).
// Counts come from GET /api/admin/metrics?section=content|ops (#1089).
// Hot content, items to recheck, and site search come from GET /api/admin/analytics-snapshot (#1092).
// Titles that still look like an email or a run of 5+ digits are not shown. CSV is built here from
// the same strings the cards render. No account, QQ number, or group id is read or written.
// Empty copy and the card shell belong to the data page (#1091).

import { emptyCopy, toCsv, type MetricsEmpty } from './metrics-client.ts'

export const FORMAT_MESSAGE = '服务返回了无法识别的数据，请稍后重试'
const METRICS_ISSUE = 1089
const SNAPSHOT_ISSUE = 1092

export type ContentView = {
  id: string
  title: string
  note: string
  loading: boolean
  error: string | null
  empty: MetricsEmpty | null
  /** Shown with the numbers when the interval really is zero. Missing sources use `empty` instead. */
  zero: string
  asOf: string | null
  csv: { filename: string; text: string } | null
  kpis: { label: string; value: string; hint: string }[]
  headers: string[]
  rows: string[][]
  /** Columns from this index use `data-col-secondary` and hide on a narrow screen. */
  secondaryFrom: number
  /** These columns are counts or rates. They use `data-num` and do not wrap. */
  numberColumns: number[]
  retry: 'content' | 'ops' | 'snapshot' | null
}

export type CardSource =
  | { state: 'loading' }
  | { state: 'error'; status: number; message: string }
  | { state: 'ready'; body: unknown }

type Flow = { added: number; previousAdded: number; delta: number }
type CountFlow = { count: number; added: number | null; previousAdded: number | null; delta: number | null }

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const num = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null
const countOf = (value: unknown) => { const n = num(value); return n !== null && n >= 0 ? n : null }

function flowOf(value: unknown): Flow | null {
  if (!isRecord(value)) return null
  const added = countOf(value.added), previousAdded = countOf(value.previousAdded), delta = num(value.delta)
  if (added === null || previousAdded === null || delta === null) return null
  return { added, previousAdded, delta }
}

function countFlow(value: unknown, allowNull: boolean): CountFlow | null {
  if (!isRecord(value)) return null
  const count = countOf(value.count)
  if (count === null) return null
  if (allowNull && value.added === null && value.previousAdded === null && value.delta === null) return { count, added: null, previousAdded: null, delta: null }
  const flow = flowOf(value)
  return flow && { count, ...flow }
}

function bag(value: unknown, keys: readonly string[]): Record<string, number> | null {
  if (!isRecord(value)) return null
  const out: Record<string, number> = {}
  for (const key of keys) {
    const n = countOf(value[key])
    if (n === null) return null
    out[key] = n
  }
  return out
}

function nullableRate(value: unknown): number | null | undefined {
  if (value === null) return null
  const n = num(value)
  if (n === null) return undefined
  return n
}

const ENTRY_STATUS = ['draft', 'published', 'hidden'] as const
const INTERVIEW_STATE = ['pending', 'published', 'hidden', 'withdrawn'] as const
const ASSIGNMENT_STATUS = ['applied', 'pending'] as const
const DELIVERY_STATE = ['sending', 'sent', 'failed', 'unknown'] as const
const MAIL_KIND = ['weekly', 'release'] as const
const MAIL_STATUS = ['sending', 'sent', 'failed'] as const

const REPORT_STATUS: Record<string, string> = {
  generating: '生成中',
  no_group_context: '没有群上下文',
  no_public_sources: '没有可公开来源',
  no_recommendations: '没有推荐',
  review_pending: '待审核',
  failed: '失败',
  review_accepted: '审核通过',
  review_rejected: '审核拒绝',
  review_uncertain: '审核不确定',
  not_public: '不公开',
}
const REPORT_REASON: Record<string, string> = {
  '': '无',
  coverage_raw_incomplete: '覆盖不完整',
  report_not_public: '报告不公开',
  generation_in_progress: '生成中',
  report_state_unavailable: '状态不可用',
  coverage_unavailable: '覆盖不可用',
}
const CONTENT_TYPE = new Set(['条目', '问答', '周报', '面经', '精华'])
const REASON_LABEL: Record<string, string> = { outdated: '过时', off_target: '没答到点上', other: '其他' }

type WindowNote = { asOf: string; previous: { from: string; to: string } | null }

function windowOf(body: Record<string, unknown>): WindowNote | null {
  const asOf = typeof body.asOf === 'string' ? body.asOf : ''
  const nested = isRecord(body.previous) && typeof body.previous.from === 'string' && typeof body.previous.to === 'string'
    ? { from: body.previous.from, to: body.previous.to }
    : null
  const flat = typeof body.previousFrom === 'string' && typeof body.previousTo === 'string'
    ? { from: body.previousFrom, to: body.previousTo }
    : null
  return { asOf, previous: nested ?? flat }
}

export type ContentMetrics = WindowNote & {
  recording: true
  entries: { total: number; byStatus: Record<string, number>; featured: number; featuredAdded: number; featuredDelta: number } & Flow
  knowledge: { total: number } & Flow
  qa: { total: number } & Flow
  interviews: { total: number; byState: Record<string, number> } & Flow
  topics: { total: number } & Flow
  assignments: { total: number; byStatus: Record<string, number> } & Flow
  review: {
    entryPending: CountFlow
    nominationsOpen: CountFlow
    interviewsPending: CountFlow
    reviewCandidates: CountFlow
    quarantined: CountFlow
  }
}

export type OpsMetrics = WindowNote & {
  recording: true
  reports: {
    runs: { total: number; published: number; byStatus: Record<string, number>; byReason: Record<string, number>; previousTotal: number; previousPublished: number; delta: number; publishedDelta: number }
    deliveries: { byState: Record<string, number>; successRate: number | null; previousSuccessRate: number | null; delta: number | null }
  }
  mail: {
    subscribers: { enabled: number; byKind: Record<string, number>; updated: number; previousUpdated: number; delta: number }
    deliveries: { byStatus: Record<string, number>; successRate: number | null; previousSuccessRate: number | null; delta: number | null }
  }
}

function stock(value: unknown, extra: (row: Record<string, unknown>, flow: Flow) => Record<string, number> | null): ({ total: number } & Flow & Record<string, number>) | null {
  if (!isRecord(value)) return null
  const total = countOf(value.total)
  const flow = flowOf(value)
  if (total === null || !flow) return null
  const more = extra(value, flow)
  if (!more) return null
  return { total, ...flow, ...more }
}

export function parseContent(body: unknown): ContentMetrics | 'before-recording' | null {
  if (!isRecord(body) || body.section !== 'content') return null
  if (body.recording === false) return 'before-recording'
  if (!isRecord(body.content) || !isRecord(body.review)) return null
  const note = windowOf(body)
  if (!note) return null
  const content = body.content
  const review = body.review
  const entries = stock(content.entries, row => {
    const byStatus = bag(row.byStatus, ENTRY_STATUS)
    const featured = countOf(row.featured), featuredAdded = countOf(row.featuredAdded), featuredDelta = num(row.featuredDelta)
    if (!byStatus || featured === null || featuredAdded === null || featuredDelta === null) return null
    return { ...byStatus, featured, featuredAdded, featuredDelta }
  })
  const knowledge = stock(content.knowledge, () => ({}))
  const qa = stock(content.qa, () => ({}))
  const interviews = stock(content.interviews, row => bag(row.byState, INTERVIEW_STATE))
  const topics = stock(content.topics, () => ({}))
  const assignments = stock(content.assignments, row => bag(row.byStatus, ASSIGNMENT_STATUS))
  const entryPending = countFlow(review.entryPending, false)
  const nominationsOpen = countFlow(review.nominationsOpen, false)
  const interviewsPending = countFlow(review.interviewsPending, false)
  const reviewCandidates = countFlow(review.reviewCandidates, true)
  const quarantined = countFlow(review.quarantined, false)
  if (!entries || !knowledge || !qa || !interviews || !topics || !assignments || !entryPending || !nominationsOpen || !interviewsPending || !reviewCandidates || !quarantined) return null
  return {
    recording: true, ...note,
    entries: { total: entries.total, added: entries.added, previousAdded: entries.previousAdded, delta: entries.delta, byStatus: { draft: entries.draft, published: entries.published, hidden: entries.hidden }, featured: entries.featured, featuredAdded: entries.featuredAdded, featuredDelta: entries.featuredDelta },
    knowledge, qa,
    interviews: { total: interviews.total, added: interviews.added, previousAdded: interviews.previousAdded, delta: interviews.delta, byState: { pending: interviews.pending, published: interviews.published, hidden: interviews.hidden, withdrawn: interviews.withdrawn } },
    topics,
    assignments: { total: assignments.total, added: assignments.added, previousAdded: assignments.previousAdded, delta: assignments.delta, byStatus: { applied: assignments.applied, pending: assignments.pending } },
    review: { entryPending, nominationsOpen, interviewsPending, reviewCandidates, quarantined },
  }
}

function labeledCounts(value: unknown, labels: Record<string, string>): Record<string, number> | null {
  if (!isRecord(value)) return null
  const out: Record<string, number> = {}
  let other = 0
  for (const [key, raw] of Object.entries(value)) {
    const n = countOf(raw)
    if (n === null || n === 0) continue
    if (labels[key]) out[labels[key]] = (out[labels[key]] ?? 0) + n
    else other += n
  }
  if (other) out['其他'] = other
  return out
}

export function parseOps(body: unknown): OpsMetrics | 'before-recording' | null {
  if (!isRecord(body) || body.section !== 'ops') return null
  if (body.recording === false) return 'before-recording'
  if (!isRecord(body.reports) || !isRecord(body.mail)) return null
  const note = windowOf(body)
  const runs = isRecord(body.reports.runs) ? body.reports.runs : null
  const deliveries = isRecord(body.reports.deliveries) ? body.reports.deliveries : null
  const subscribers = isRecord(body.mail.subscribers) ? body.mail.subscribers : null
  const mailDeliveries = isRecord(body.mail.deliveries) ? body.mail.deliveries : null
  if (!note || !runs || !deliveries || !subscribers || !mailDeliveries) return null
  const total = countOf(runs.total), published = countOf(runs.published)
  const previousTotal = countOf(runs.previousTotal), previousPublished = countOf(runs.previousPublished)
  const delta = num(runs.delta), publishedDelta = num(runs.publishedDelta)
  const byState = bag(deliveries.byState, DELIVERY_STATE)
  const successRate = nullableRate(deliveries.successRate)
  const previousSuccessRate = nullableRate(deliveries.previousSuccessRate)
  const rateDelta = nullableRate(deliveries.delta)
  const enabled = countOf(subscribers.enabled)
  const byKind = bag(subscribers.byKind, MAIL_KIND)
  const updated = countOf(subscribers.updated), previousUpdated = countOf(subscribers.previousUpdated), subDelta = num(subscribers.delta)
  const byStatus = bag(mailDeliveries.byStatus, MAIL_STATUS)
  const mailRate = nullableRate(mailDeliveries.successRate)
  const mailPrev = nullableRate(mailDeliveries.previousSuccessRate)
  const mailDelta = nullableRate(mailDeliveries.delta)
  const reasons = labeledCounts(runs.byReason, REPORT_REASON)
  const statuses = labeledCounts(runs.byStatus, REPORT_STATUS)
  if (total === null || published === null || previousTotal === null || previousPublished === null || delta === null || publishedDelta === null || !byState || successRate === undefined || previousSuccessRate === undefined || rateDelta === undefined || enabled === null || !byKind || updated === null || previousUpdated === null || subDelta === null || !byStatus || mailRate === undefined || mailPrev === undefined || mailDelta === undefined || !reasons || !statuses) return null
  return {
    recording: true, ...note,
    reports: {
      runs: { total, published, byStatus: statuses, byReason: reasons, previousTotal, previousPublished, delta, publishedDelta },
      deliveries: { byState, successRate, previousSuccessRate, delta: rateDelta },
    },
    mail: {
      subscribers: { enabled, byKind, updated, previousUpdated, delta: subDelta },
      deliveries: { byStatus, successRate: mailRate, previousSuccessRate: mailPrev, delta: mailDelta },
    },
  }
}

const UNSAFE = /@|＠|[0-9０-９]{5}/
export function publicTitle(value: unknown): string {
  if (typeof value !== 'string') return ''
  const title = value.trim().slice(0, 80)
  if (!title || UNSAFE.test(title)) return ''
  return title
}

type Hot = { type: string; title: string; opens: number; dwell: number | null; completion: number | null }
type ReviewItem = { type: string; title: string; notUseful: number; reasons: Record<string, number> }
type Term = { term: string; count: number }

export type SnapshotMetrics = {
  tone: 'ready' | 'zero' | 'before-recording' | 'missing'
  through: string
  asOf?: string
  hot: Hot[]
  review: ReviewItem[]
  searches: number
  zeroResults: number
  zeroRate: number | null
  rateLimited: number | null
  zeroTerms: Term[]
}

function safeId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null
}

function contentType(value: unknown): string | null {
  return typeof value === 'string' && CONTENT_TYPE.has(value) ? value : null
}

function unitRate(value: unknown): number | null {
  const n = num(value)
  return n !== null && n >= 0 && n <= 1 ? n : null
}

function dwellSeconds(value: unknown): number | null {
  const n = num(value)
  return n !== null && n >= 0 && n <= 86_400 ? n : null
}

function readHot(value: unknown, into: Map<string, { type: string; title: string; opens: number; dwell: number; dwellOpens: number; completion: number; completionOpens: number }>) {
  if (!Array.isArray(value)) return
  for (const row of value) {
    if (!isRecord(row)) continue
    const type = contentType(row.type)
    const id = safeId(row.id)
    const opens = countOf(row.opens)
    if (!type || !id || !opens) continue
    const key = `${type}\u0000${id}`
    const cur = into.get(key) ?? { type, title: '', opens: 0, dwell: 0, dwellOpens: 0, completion: 0, completionOpens: 0 }
    cur.opens += opens
    const title = publicTitle(row.title)
    if (title) cur.title = title
    const dwell = dwellSeconds(row.dwellSeconds ?? row.dwell_seconds)
    if (dwell !== null) { cur.dwell += dwell * opens; cur.dwellOpens += opens }
    const completion = unitRate(row.completionRate ?? row.completion_rate)
    if (completion !== null) { cur.completion += completion * opens; cur.completionOpens += opens }
    into.set(key, cur)
  }
}

function readReview(value: unknown, into: Map<string, ReviewItem>) {
  if (!Array.isArray(value)) return
  for (const row of value) {
    if (!isRecord(row)) continue
    const type = contentType(row.type)
    const id = safeId(row.id)
    const notUseful = countOf(row.notUseful ?? row.not_useful)
    if (!type || !id || !notUseful) continue
    const key = `${type}\u0000${id}`
    const cur = into.get(key) ?? { type, title: '', notUseful: 0, reasons: {} }
    cur.notUseful += notUseful
    const title = publicTitle(row.title)
    if (title) cur.title = title
    if (isRecord(row.reasons)) {
      for (const reason of Object.keys(REASON_LABEL)) {
        const n = countOf(row.reasons[reason])
        if (n) cur.reasons[reason] = (cur.reasons[reason] ?? 0) + n
      }
    }
    into.set(key, cur)
  }
}

function readTerms(value: unknown, into: Map<string, number>) {
  if (!Array.isArray(value)) return
  for (const row of value) {
    if (!isRecord(row)) continue
    const term = publicTitle(row.term)
    const count = countOf(row.count)
    if (!term || !count) continue
    into.set(term, (into.get(term) ?? 0) + count)
  }
}

export function parseSnapshot(body: unknown): SnapshotMetrics | null {
  if (!isRecord(body)) return null
  if (body.available === false && body.reason === 'before-recording') return { tone: 'before-recording', through: '', hot: [], review: [], searches: 0, zeroResults: 0, zeroRate: null, rateLimited: null, zeroTerms: [] }
  if (body.available === false) return { tone: 'missing', through: '', hot: [], review: [], searches: 0, zeroResults: 0, zeroRate: null, rateLimited: null, zeroTerms: [] }
  const from = typeof body.from === 'string' ? body.from : ''
  const to = typeof body.to === 'string' ? body.to : ''
  const firstDay = typeof body.firstDay === 'string' ? body.firstDay : ''
  if (firstDay && to && to < firstDay) return { tone: 'before-recording', through: '', hot: [], review: [], searches: 0, zeroResults: 0, zeroRate: null, rateLimited: null, zeroTerms: [] }
  // #1092 writes `items`. The stand-in this tab was built against used `days`; both are one row per day.
  const rows = Array.isArray(body.items) ? body.items : body.days
  if (!Array.isArray(rows)) return null
  if (rows.length === 0 && (body.through === null || body.through === undefined) && !firstDay) return { tone: 'missing', through: '', hot: [], review: [], searches: 0, zeroResults: 0, zeroRate: null, rateLimited: null, zeroTerms: [] }
  const hotMap = new Map<string, { type: string; title: string; opens: number; dwell: number; dwellOpens: number; completion: number; completionOpens: number }>()
  const reviewMap = new Map<string, ReviewItem>()
  const terms = new Map<string, number>()
  let searches = 0, zeroResults = 0, limited = 0, limitedSeen = false
  let through = typeof body.through === 'string' ? body.through : ''
  for (const day of rows) {
    if (!isRecord(day) || typeof day.day !== 'string') return null
    if (from && to && (day.day < from || day.day > to)) continue
    if (!through || day.day > through) through = day.day
    const daySearches = countOf(day.searches ?? day.search)
    const dayZero = countOf(day.searches_zero_result ?? day.searchesZeroResult)
    if (daySearches === null || dayZero === null) return null
    searches += daySearches
    zeroResults += dayZero
    const limitedRaw = day.search_rate_limited ?? day.searchRateLimited ?? (isRecord(day.json) ? day.json.searchRateLimited ?? day.json.search_rate_limited : undefined)
    if (limitedRaw !== undefined) {
      const n = countOf(limitedRaw)
      if (n === null) return null
      limited += n
      limitedSeen = true
    }
    const json = isRecord(day.json) ? day.json : {}
    readHot(json.content ?? json.hotContent ?? json.topContent, hotMap)
    readReview(json.review, reviewMap)
    readTerms(json.zeroTerms ?? json.topZeroTerms, terms)
  }
  const hot = [...hotMap.values()].sort((a, b) => b.opens - a.opens || a.title.localeCompare(b.title, 'zh')).slice(0, 10).map(item => ({
    type: item.type,
    title: item.title || '（无标题）',
    opens: item.opens,
    dwell: item.dwellOpens ? item.dwell / item.dwellOpens : null,
    completion: item.completionOpens ? item.completion / item.completionOpens : null,
  }))
  const review = [...reviewMap.values()].sort((a, b) => b.notUseful - a.notUseful || a.title.localeCompare(b.title, 'zh')).slice(0, 10).map(item => ({ ...item, title: item.title || '（无标题）' }))
  const zeroTerms = [...terms].map(([term, count]) => ({ term, count })).sort((a, b) => b.count - a.count || a.term.localeCompare(b.term, 'zh')).slice(0, 10)
  const zeroRate = searches ? Math.round((zeroResults / searches) * 10_000) / 10_000 : null
  const quiet = hot.length === 0 && review.length === 0 && searches === 0 && zeroTerms.length === 0 && (limitedSeen ? limited === 0 : true)
  const asOf = typeof body.asOf === 'string' ? body.asOf : ''
  return { tone: quiet ? 'zero' : 'ready', through, asOf, hot, review, searches, zeroResults, zeroRate, rateLimited: limitedSeen ? limited : null, zeroTerms }
}

const signed = (n: number | null) => n === null ? '—' : n > 0 ? `+${n}` : String(n)
const countText = (n: number) => Math.round(n).toLocaleString('zh-CN')
const percent = (rate: number | null) => rate === null ? '—' : `${(Math.round(rate * 1000) / 10).toFixed(1)}%`
const points = (delta: number | null) => delta === null ? '较上一段 —' : `较上一段 ${delta > 0 ? '+' : ''}${(Math.round(delta * 1000) / 10).toFixed(1)} 个百分点`
const dwellText = (seconds: number | null) => {
  if (seconds === null) return '—'
  if (seconds < 60) return `${Math.round(seconds)} 秒`
  return `${Math.round(seconds / 60)} 分`
}
const compared = (flow: { delta: number | null }) => `较上一段 ${signed(flow.delta)}`

const zeroEmpty = (): MetricsEmpty => ({ kind: 'zero', since: null, issue: null })
const beforeEmpty = (): MetricsEmpty => ({ kind: 'before-recording', since: null, issue: null })
const missingEmpty = (issue: number): MetricsEmpty => ({ kind: 'source-missing', since: null, issue: String(issue) })

function compareNote(note: WindowNote | null): string {
  return note?.previous ? `对比 ${note.previous.from} 至 ${note.previous.to}` : ''
}

function csvText(kpis: ContentView['kpis'], headers: string[], rows: string[][], zero: boolean): string | null {
  const parts: string[] = []
  if (kpis.length) parts.push(toCsv(['指标', '数值', '说明'], kpis.map(item => [item.label, item.value, item.hint])))
  if (headers.length && (rows.length || zero)) {
    const table = toCsv(headers, rows)
    parts.push(parts.length ? table.replace(/^\uFEFF/, '') : table)
  }
  return parts.length ? parts.join('\r\n') : null
}

function view(partial: Pick<ContentView, 'id' | 'title' | 'retry'> & Partial<ContentView>): ContentView {
  const kpis = partial.kpis ?? []
  const headers = partial.headers ?? []
  const rows = partial.rows ?? []
  const zero = partial.zero ?? ''
  const showNumbers = !partial.loading && !partial.error && !partial.empty
  const text = showNumbers ? csvText(kpis, headers, rows, !!zero || rows.length > 0) : null
  return {
    note: '', loading: false, error: null, empty: null, zero: '', asOf: null,
    kpis, headers, rows, secondaryFrom: headers.length, numberColumns: [], ...partial,
    csv: text ? { filename: `${partial.title}.csv`, text } : null,
  }
}

function blocked(issue: number, source: CardSource, retry: ContentView['retry']): ContentView | null {
  if (source.state === 'loading') return view({ id: 'x', title: '', retry: null, loading: true })
  if (source.state === 'error' && source.status === 404) return view({ id: 'x', title: '', retry: null, empty: missingEmpty(issue) })
  if (source.state === 'error') return view({ id: 'x', title: '', retry, error: source.message })
  return null
}

function pair(label: string, value: string, hint: string) {
  return { label, value, hint }
}

export function contentViews(sources: { content: CardSource; ops: CardSource; snapshot: CardSource }): ContentView[] {
  return [...inventoryCards(sources.content), ...queueCards(sources.content), ...snapshotCards(sources.snapshot), ...opsCards(sources.ops)]
}

function named(card: ContentView, id: string, title: string, retry: ContentView['retry']): ContentView {
  return view({ ...card, id, title, retry: card.error ? retry : null })
}

function inventoryCards(source: CardSource): ContentView[] {
  const blockedCard = blocked(METRICS_ISSUE, source, 'content')
  if (blockedCard) return [named(blockedCard, 'inventory', '内容库存', 'content'), named(blockedCard, 'queue', '审核队列', 'content')]
  const parsed = source.state === 'ready' ? parseContent(source.body) : null
  if (parsed === 'before-recording') return [view({ id: 'inventory', title: '内容库存', retry: null, empty: beforeEmpty() }), view({ id: 'queue', title: '审核队列', retry: null, empty: beforeEmpty() })]
  if (!parsed) return [view({ id: 'inventory', title: '内容库存', retry: 'content', error: FORMAT_MESSAGE }), view({ id: 'queue', title: '审核队列', retry: 'content', error: FORMAT_MESSAGE })]
  const { entries, knowledge, qa, interviews, topics, assignments } = parsed
  const quiet = [entries.total, knowledge.total, qa.total, interviews.total, topics.total, assignments.total, entries.featured].every(n => n === 0)
    && [entries, knowledge, qa, interviews, topics, assignments].every(item => item.added === 0)
  const kpis = [
    pair('条目', countText(entries.total), `本段新增 ${countText(entries.added)} · ${compared(entries)} · 已公开 ${countText(entries.byStatus.published)} · 草稿 ${countText(entries.byStatus.draft)} · 已隐藏 ${countText(entries.byStatus.hidden)}`),
    pair('精华', countText(knowledge.total), `本段新增 ${countText(knowledge.added)} · ${compared(knowledge)}`),
    pair('面经', countText(interviews.total), `本段新增 ${countText(interviews.added)} · ${compared(interviews)} · 待审 ${countText(interviews.byState.pending)} · 已公开 ${countText(interviews.byState.published)}`),
    pair('公开问答', countText(qa.total), `本段新增 ${countText(qa.added)} · ${compared(qa)}`),
    pair('话题', countText(topics.total), `本段新增 ${countText(topics.added)} · ${compared(topics)}`),
    pair('精选', countText(entries.featured), `本段新增 ${countText(entries.featuredAdded)} · 较上一段 ${signed(entries.featuredDelta)}`),
    pair('话题归类', countText(assignments.total), `本段更新 ${countText(assignments.added)} · ${compared(assignments)} · 待确认 ${countText(assignments.byStatus.pending)}`),
  ]
  return [view({ id: 'inventory', title: '内容库存', retry: null, note: compareNote(parsed), asOf: parsed.asOf || null, zero: quiet ? emptyCopy(zeroEmpty()) : '', kpis })]
}

function queueCards(source: CardSource): ContentView[] {
  if (source.state !== 'ready') return []
  const parsed = parseContent(source.body)
  if (!parsed || parsed === 'before-recording') return []
  const { review } = parsed
  const counts = [review.entryPending, review.nominationsOpen, review.interviewsPending, review.reviewCandidates, review.quarantined]
  const quiet = counts.every(item => item.count === 0)
  const hint = (item: CountFlow) => item.delta === null ? '没有时间列，不算环比' : `本段新增 ${countText(item.added ?? 0)} · ${compared(item)}`
  const kpis = [
    pair('待应用更新', countText(review.entryPending.count), hint(review.entryPending)),
    pair('未决定提名', countText(review.nominationsOpen.count), hint(review.nominationsOpen)),
    pair('待审面经', countText(review.interviewsPending.count), hint(review.interviewsPending)),
    pair('未通过候选', countText(review.reviewCandidates.count), hint(review.reviewCandidates)),
    pair('已隔离', countText(review.quarantined.count), hint(review.quarantined)),
  ]
  return [view({ id: 'queue', title: '审核队列', retry: null, note: compareNote(parsed), asOf: parsed.asOf || null, zero: quiet ? emptyCopy(zeroEmpty()) : '', kpis })]
}

function snapshotCards(source: CardSource): ContentView[] {
  const ids: [string, string][] = [['hot', '热门内容'], ['recheck', '待复查'], ['search', '站内搜索']]
  const blockedCard = blocked(SNAPSHOT_ISSUE, source, 'snapshot')
  if (blockedCard) return ids.map(([id, title]) => named(blockedCard, id, title, 'snapshot'))
  const parsed = source.state === 'ready' ? parseSnapshot(source.body) : null
  if (!parsed) return ids.map(([id, title]) => view({ id, title, retry: 'snapshot', error: FORMAT_MESSAGE }))
  if (parsed.tone === 'before-recording' || parsed.tone === 'missing') {
    const empty = parsed.tone === 'missing' ? missingEmpty(SNAPSHOT_ISSUE) : beforeEmpty()
    return ids.map(([id, title]) => view({ id, title, retry: null, empty }))
  }
  const note = parsed.through ? `截至 ${parsed.through} 日快照` : '每晚快照'
  const hotRows = parsed.hot.map(item => [item.type, item.title, countText(item.opens), dwellText(item.dwell), percent(item.completion)])
  const reviewRows = parsed.review.map(item => [item.type, item.title, countText(item.notUseful), reasonLine(item.reasons)])
  const termRows = parsed.zeroTerms.map(item => [item.term, countText(item.count)])
  const searchQuiet = parsed.searches === 0 && parsed.zeroTerms.length === 0 && !parsed.rateLimited
  const searchKpis = [
    pair('搜索次数', countText(parsed.searches), parsed.zeroResults ? `零结果 ${countText(parsed.zeroResults)} 次` : '没有零结果'),
    pair('零结果率', percent(parsed.zeroRate), parsed.searches ? '' : '这个区间里没有搜索'),
    pair('限流', parsed.rateLimited === null ? '—' : countText(parsed.rateLimited), parsed.rateLimited === null ? emptyCopy(missingEmpty(SNAPSHOT_ISSUE)) : '搜索框出现「搜得太快了」的次数'),
  ]
  return [
    view({ id: 'hot', title: '热门内容', retry: null, note, asOf: parsed.asOf || null, zero: parsed.hot.length ? '' : emptyCopy(zeroEmpty()), headers: ['类型', '标题', '打开', '停留', '读完率'], rows: hotRows, secondaryFrom: 3, numberColumns: [2, 3, 4] }),
    view({ id: 'recheck', title: '待复查', retry: null, note, asOf: parsed.asOf || null, zero: parsed.review.length ? '' : emptyCopy(zeroEmpty()), headers: ['类型', '标题', '没用', '原因'], rows: reviewRows, secondaryFrom: 3, numberColumns: [2] }),
    view({ id: 'search', title: '站内搜索', retry: null, note, asOf: parsed.asOf || null, zero: searchQuiet ? emptyCopy(zeroEmpty()) : '', kpis: searchKpis, headers: ['零结果词', '次数'], rows: termRows, secondaryFrom: 2, numberColumns: [1] }),
  ]
}

function reasonLine(reasons: Record<string, number>): string {
  const parts = Object.keys(REASON_LABEL).filter(key => reasons[key]).map(key => `${REASON_LABEL[key]} ${reasons[key]}`)
  return parts.join(' · ')
}

function opsCards(source: CardSource): ContentView[] {
  const blockedCard = blocked(METRICS_ISSUE, source, 'ops')
  if (blockedCard) return [named(blockedCard, 'reports', '报告发布', 'ops'), named(blockedCard, 'mail', '邮件订阅', 'ops')]
  const parsed = source.state === 'ready' ? parseOps(source.body) : null
  if (parsed === 'before-recording') return [view({ id: 'reports', title: '报告发布', retry: null, empty: beforeEmpty() }), view({ id: 'mail', title: '邮件订阅', retry: null, empty: beforeEmpty() })]
  if (!parsed) return [view({ id: 'reports', title: '报告发布', retry: 'ops', error: FORMAT_MESSAGE }), view({ id: 'mail', title: '邮件订阅', retry: 'ops', error: FORMAT_MESSAGE })]
  const { reports, mail } = parsed
  const deliverySum = DELIVERY_STATE.reduce((sum, key) => sum + reports.deliveries.byState[key], 0)
  const reportsQuiet = reports.runs.total === 0 && deliverySum === 0
  const mailSum = MAIL_STATUS.reduce((sum, key) => sum + mail.deliveries.byStatus[key], 0)
  const mailQuiet = mail.subscribers.enabled === 0 && mail.subscribers.updated === 0 && mailSum === 0
  const statusRows = Object.entries(reports.runs.byStatus).map(([label, n]) => [label, countText(n)])
  const reasonRows = Object.entries(reports.runs.byReason).map(([label, n]) => [label, countText(n)])
  return [
    view({
      id: 'reports', title: '报告发布', retry: null, note: compareNote(parsed), asOf: parsed.asOf || null, zero: reportsQuiet ? emptyCopy(zeroEmpty()) : '',
      kpis: [
        pair('窗口', countText(reports.runs.total), `较上一段 ${signed(reports.runs.delta)}`),
        pair('已发布', countText(reports.runs.published), `较上一段 ${signed(reports.runs.publishedDelta)}`),
        pair('投递成功率', percent(reports.deliveries.successRate), `${points(reports.deliveries.delta)} · 已送达 ${countText(reports.deliveries.byState.sent)} · 失败 ${countText(reports.deliveries.byState.failed)} · 发送中 ${countText(reports.deliveries.byState.sending)} · 结果不明 ${countText(reports.deliveries.byState.unknown)}`),
      ],
      headers: ['状态或原因', '次数'],
      rows: [...statusRows, ...reasonRows],
      numberColumns: [1],
    }),
    view({
      id: 'mail', title: '邮件订阅', retry: null, note: compareNote(parsed), asOf: parsed.asOf || null, zero: mailQuiet ? emptyCopy(zeroEmpty()) : '',
      kpis: [
        pair('已打开的开关', countText(mail.subscribers.enabled), `周报 ${countText(mail.subscribers.byKind.weekly)} · 版本公告 ${countText(mail.subscribers.byKind.release)} · 同一人打开两项算两个`),
        pair('区间内有改动', countText(mail.subscribers.updated), compared(mail.subscribers)),
        pair('发送成功率', percent(mail.deliveries.successRate), `${points(mail.deliveries.delta)} · 已送达 ${countText(mail.deliveries.byStatus.sent)} · 失败 ${countText(mail.deliveries.byStatus.failed)} · 发送中 ${countText(mail.deliveries.byStatus.sending)}`),
      ],
    }),
  ]
}
