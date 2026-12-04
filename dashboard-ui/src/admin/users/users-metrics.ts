/**
 * #1094 counts for the admin「用户与留存」tab. The response is only numbers and dates.
 * A payload that carries an account, an email or a QQ number is rejected whole, so the
 * card cannot render it. Field names are the contract for #1088 and #1092 until those
 * endpoints exist; the mock server speaks the same shape.
 *
 * GET /api/admin/metrics?section=users&from&to  (#1088)
 *   section, from, to, asOf, timezone,
 *   newAccounts / activeAccounts / deleted: { value, previous, delta, ratio }
 *   bindings: { bound, accounts, rate } with the same shape; rate.value is a fraction or null
 *   guest: { questions, capHits, limit, days }   login: { sends, days }
 *   previous is 0 when the window before `from` was empty. delta may be negative.
 *
 * GET /api/usage-stats?from&to  (#1090; without the query the old 8 weeks still return)
 *   { since, weeks: [{ week, active, newAccounts, returnedNextWeek }] }
 *   active / returnedNextWeek are null when that week cannot be scored yet.
 *
 * GET /api/admin/analytics-snapshot?from&to  (#1092)
 *   { timeZone, from, to, asOf, items: [{ day, login_page_opens, login_successes,
 *     onboarding_welcome, onboarding_first_question, onboarding_bind_qq,
 *     json }] }
 *   An older stand-in `{ asOf, since, days }` still parses. Optional json keys
 *   login_methods, login_failures, login_entries and onboarding are summed when
 *   present. This snapshot's json does not carry them; those lines stay 0, and
 *   a missing view or skip stays blank. Free-text fields are not read.
 */

export const MELBOURNE = 'Australia/Melbourne'
const DAY_MS = 86_400_000
const DAY = /^\d{4}-\d{2}-\d{2}$/
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/
const COUNT_MAX = 1_000_000
const FORBIDDEN_KEY = /^(email|e-mail|qq|qqId|qq_id|userId|user_id|accountId|account_id|phone|token|password|secret|ip)$/i

export type RangePreset = 'today' | '7d' | '30d' | '90d' | 'custom'
export type CountDelta = { value: number; previous: number }
export type RateDelta = { value: number | null; previous: number | null }
export type UsersMetrics = {
  from: string
  to: string
  asOf: string
  newAccounts: CountDelta
  activeAccounts: CountDelta
  deleted: CountDelta
  bindings: { bound: CountDelta; accounts: CountDelta; rate: RateDelta }
  guest: { questions: CountDelta; capHits: CountDelta; limit: number }
  login: { sends: CountDelta }
}
export type CohortWeek = { week: string; active: number | null; newAccounts: number; returnedNextWeek: number | null }
export type Cohort = { since: string | null; weeks: CohortWeek[] }
export type EntrySource = 'home_guide' | 'header' | 'quota_exhausted' | 'answer_followup'
export type StepName = 'welcome' | 'first_question' | 'bind_qq'
export type LoginDetail = {
  pageOpens: number
  successes: number
  methods: { code: number; link: number }
  failures: { code_wrong: number; code_expired: number; send_failed: number }
  entries: { source: EntrySource; clicks: number }[]
}
export type OnboardingStep = { step: 1 | 2 | 3; name: StepName; viewed: number | null; completed: number; skipped: number | null }
export type OnboardingDetail = { steps: OnboardingStep[]; done: number }
export type SnapshotReady = { kind: 'ready'; asOf: string | null; login: LoginDetail; onboarding: OnboardingDetail }
export type SnapshotView = { kind: 'missing' } | { kind: 'before' } | { kind: 'zero' } | SnapshotReady

const ENTRY_SOURCES: EntrySource[] = ['home_guide', 'header', 'quota_exhausted', 'answer_followup']
const STEP_DEFS: { step: 1 | 2 | 3; name: StepName; column: string }[] = [
  { step: 1, name: 'welcome', column: 'onboarding_welcome' },
  { step: 2, name: 'first_question', column: 'onboarding_first_question' },
  { step: 3, name: 'bind_qq', column: 'onboarding_bind_qq' },
]
export const STEP_LABEL: Record<StepName, string> = { welcome: '认识', first_question: '第一次提问', bind_qq: '绑定 QQ' }
export const ENTRY_LABEL: Record<EntrySource, string> = {
  home_guide: '首页引导', header: '顶栏', quota_exhausted: '次数用完', answer_followup: '回答后追问',
}
export const FAILURE_LABEL = { code_wrong: '验证码不对', code_expired: '验证码过期', send_failed: '邮件没发出去' } as const

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A string may be a date or a fixed event value. Anything with an address or a long digit run is an identifier. */
export function leaksIdentifier(value: unknown, depth = 0): boolean {
  if (depth > 8) return true
  if (value == null || typeof value === 'boolean') return false
  if (typeof value === 'number') return !Number.isFinite(value) || Math.abs(value) > COUNT_MAX
  if (typeof value === 'string') {
    if (value.includes('@')) return true
    const rest = value.replace(/\d{4}-\d{2}-\d{2}/g, '')
    return /\d{5,}/.test(rest)
  }
  if (Array.isArray(value)) return value.some(item => leaksIdentifier(item, depth + 1))
  if (!isRecord(value)) return true
  return Object.entries(value).some(([key, child]) => FORBIDDEN_KEY.test(key) || leaksIdentifier(child, depth + 1))
}

export function melbourneDay(at: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: MELBOURNE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at))
}

/** Clock time in Melbourne, for the「数据截至」line. */
export function melbourneStamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('zh-CN', { timeZone: MELBOURNE, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d) + n * DAY_MS).toISOString().slice(0, 10)
}

const isDay = (value: string) => DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))

export function rangeFor(preset: Exclude<RangePreset, 'custom'>, today: string): { from: string; to: string } {
  const span = preset === 'today' ? 0 : preset === '7d' ? 6 : preset === '30d' ? 29 : 89
  return { from: addDays(today, -span), to: today }
}

export function readRange(search: string, today: string): { preset: RangePreset; from: string; to: string } {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const preset = params.get('range')
  if (preset === 'today' || preset === '7d' || preset === '30d' || preset === '90d') return { preset, ...rangeFor(preset, today) }
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  if (isDay(from) && isDay(to) && from <= to) return { preset: 'custom', from, to }
  return { preset: '30d', ...rangeFor('30d', today) }
}

export function compareText(value: number, previous: number | null): string {
  if (previous === null) return '上一区间还没有记录'
  if (previous === value) return '较上一区间持平'
  if (previous === 0) return '上一区间是 0'
  const pct = Math.round(((value - previous) / previous) * 100)
  return `较上一区间 ${pct > 0 ? '+' : ''}${pct}%`
}

export function percent(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`
}

export function rateCompare(rate: number | null, previous: number | null): string {
  if (rate === null || previous === null) return '上一区间还没有记录'
  return compareText(Math.round(rate * 100), Math.round(previous * 100))
}

/** Null active means recording had not started by that Sunday. The dash never stands alone. */
export function activeNote(active: number | null): string | null {
  return active === null ? '记录开始前，这一周没有活跃数' : null
}

/** Null return means the next week is still open, or recording had not started. */
export function returnNote(week: CohortWeek): string | null {
  if (week.returnedNextWeek !== null) return null
  if (week.active === null) return '记录开始前，还算不出次周回访'
  if (week.newAccounts === 0) return '这一周没有新账号'
  return '次周还没过完，回访还不能算'
}

export function returnValue(week: CohortWeek): string {
  if (week.returnedNextWeek === null) return '—'
  if (week.newAccounts === 0) return '0'
  return `${week.returnedNextWeek} · ${Math.round((week.returnedNextWeek / week.newAccounts) * 100)}%`
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= COUNT_MAX ? value : undefined
}

function delta(value: unknown): CountDelta | undefined {
  if (!isRecord(value)) return undefined
  const current = count(value.value)
  const previous = count(value.previous)
  if (current === undefined || previous === undefined) return undefined
  return { value: current, previous }
}

function rateDelta(value: unknown): RateDelta | undefined {
  if (!isRecord(value)) return undefined
  const current = fraction(value.value)
  const previous = fraction(value.previous)
  if (current === undefined || previous === undefined) return undefined
  return { value: current, previous }
}

function fraction(value: unknown): number | null | undefined {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return undefined
  return value
}

function dayField(value: unknown): string | null | undefined {
  if (value === null) return null
  return typeof value === 'string' && isDay(value) ? value : undefined
}

export function parseMetrics(value: unknown): UsersMetrics | null {
  if (!isRecord(value) || leaksIdentifier(value) || value.section !== 'users') return null
  if (value.timezone !== undefined && value.timezone !== MELBOURNE) return null
  const from = typeof value.from === 'string' && isDay(value.from) ? value.from : ''
  const to = typeof value.to === 'string' && isDay(value.to) ? value.to : ''
  if (!from || !to || from > to) return null
  if (typeof value.asOf !== 'string' || !ISO.test(value.asOf)) return null
  const newAccounts = delta(value.newAccounts)
  const activeAccounts = delta(value.activeAccounts)
  const deleted = delta(value.deleted)
  const bindings = isRecord(value.bindings) ? value.bindings : undefined
  const guest = isRecord(value.guest) ? value.guest : undefined
  const login = isRecord(value.login) ? value.login : undefined
  const bound = bindings && delta(bindings.bound)
  const accounts = bindings && delta(bindings.accounts)
  const rate = bindings && rateDelta(bindings.rate)
  const questions = guest && delta(guest.questions)
  const capHits = guest && delta(guest.capHits)
  const limit = guest ? count(guest.limit) : undefined
  const sends = login && delta(login.sends)
  if (!newAccounts || !activeAccounts || !deleted || !bound || !accounts || !rate || !questions || !capHits || limit === undefined || !sends) return null
  if (bound.value > accounts.value) return null
  if (accounts.value === 0 && rate.value !== null) return null
  return {
    from, to, asOf: value.asOf, newAccounts, activeAccounts, deleted,
    bindings: { bound, accounts, rate },
    guest: { questions, capHits, limit },
    login: { sends },
  }
}

export type MetricsView = { kind: 'zero'; metrics: UsersMetrics } | { kind: 'ready'; metrics: UsersMetrics }

export function metricsView(metrics: UsersMetrics): MetricsView {
  const flow = [metrics.newAccounts, metrics.activeAccounts, metrics.deleted, metrics.guest.questions, metrics.guest.capHits, metrics.login.sends, metrics.bindings.bound, metrics.bindings.accounts]
  const quiet = flow.every(item => item.value === 0 && item.previous === 0)
    && metrics.bindings.rate.value === null && metrics.bindings.rate.previous === null
  return quiet ? { kind: 'zero', metrics } : { kind: 'ready', metrics }
}

function weekOf(value: unknown): CohortWeek | null {
  if (!isRecord(value) || typeof value.week !== 'string' || !isDay(value.week)) return null
  const active = value.active === null ? null : count(value.active)
  const returned = value.returnedNextWeek === null ? null : count(value.returnedNextWeek)
  const created = count(value.newAccounts)
  if (active === undefined || returned === undefined || created === undefined) return null
  return { week: value.week, active, newAccounts: created, returnedNextWeek: returned }
}

/** Weeks that overlap the inclusive Melbourne range. Unknown fields are dropped, not shown. */
export function parseCohort(value: unknown, from: string, to: string): Cohort | null {
  if (!isRecord(value) || leaksIdentifier(value) || !Array.isArray(value.weeks)) return null
  const since = dayField(value.since)
  if (since === undefined) return null
  const weeks: CohortWeek[] = []
  for (const item of value.weeks) {
    const week = weekOf(item)
    if (!week) return null
    if (week.week <= to && addDays(week.week, 6) >= from) weeks.push(week)
  }
  weeks.sort((a, b) => a.week < b.week ? -1 : 1)
  return { since, weeks }
}

export function cohortEmpty(cohort: Cohort): 'before' | 'zero' | null {
  if (cohort.weeks.length) return null
  return cohort.since === null ? 'before' : 'zero'
}

function sumCount(current: number, value: unknown): number | null {
  if (value === undefined) return current
  const next = count(value)
  return next === undefined ? null : current + next
}

function parseSnapshotDays(value: Record<string, unknown>): SnapshotView | null {
  const days = Array.isArray(value.items) ? value.items : Array.isArray(value.days) ? value.days : [value]
  if (!days.length) return value.since === null ? { kind: 'before' } : typeof value.since === 'string' ? { kind: 'zero' } : { kind: 'missing' }
  const login: LoginDetail = {
    pageOpens: 0, successes: 0,
    methods: { code: 0, link: 0 },
    failures: { code_wrong: 0, code_expired: 0, send_failed: 0 },
    entries: ENTRY_SOURCES.map(source => ({ source, clicks: 0 })),
  }
  const steps = STEP_DEFS.map(def => ({ ...def, viewed: 0, completed: 0, skipped: 0, sawView: false, sawSkip: false }))
  let saw = false
  let done = 0
  for (const day of days) {
    if (!isRecord(day)) return null
    const opens = sumCount(login.pageOpens, day.login_page_opens)
    const successes = sumCount(login.successes, day.login_successes)
    const finished = sumCount(done, day.onboarding_done)
    if (opens === null || successes === null || finished === null) return null
    if (day.login_page_opens !== undefined || day.login_successes !== undefined) saw = true
    login.pageOpens = opens
    login.successes = successes
    done = finished
    const json = isRecord(day.json) ? day.json : undefined
    const methods = json && isRecord(json.login_methods) ? json.login_methods : undefined
    const failures = json && isRecord(json.login_failures) ? json.login_failures : undefined
    const entries = json && isRecord(json.login_entries) ? json.login_entries : undefined
    const onboard = json && isRecord(json.onboarding) ? json.onboarding : undefined
    if (methods || failures || entries || onboard) saw = true
    if (methods) {
      const code = sumCount(login.methods.code, methods.code)
      const link = sumCount(login.methods.link, methods.link)
      if (code === null || link === null) return null
      login.methods = { code, link }
    }
    if (failures) {
      const codeWrong = sumCount(login.failures.code_wrong, failures.code_wrong)
      const codeExpired = sumCount(login.failures.code_expired, failures.code_expired)
      const sendFailed = sumCount(login.failures.send_failed, failures.send_failed)
      if (codeWrong === null || codeExpired === null || sendFailed === null) return null
      login.failures = { code_wrong: codeWrong, code_expired: codeExpired, send_failed: sendFailed }
    }
    if (entries) {
      for (const entry of login.entries) {
        const clicks = sumCount(entry.clicks, entries[entry.source])
        if (clicks === null) return null
        entry.clicks = clicks
      }
    }
    for (const step of steps) {
      const raw = onboard ? onboard[step.name] : undefined
      const block = isRecord(raw) ? raw : undefined
      if (block) {
        saw = true
        if (block.view !== undefined) step.sawView = true
        if (block.skip !== undefined) step.sawSkip = true
        const viewed = sumCount(step.viewed, block.view)
        const completed = sumCount(step.completed, block.complete)
        const skipped = sumCount(step.skipped, block.skip)
        if (viewed === null || completed === null || skipped === null) return null
        step.viewed = viewed
        step.completed = completed
        step.skipped = skipped
      }
      if (day[step.column] !== undefined) {
        saw = true
        if (!block || block.complete === undefined) {
          const completed = sumCount(step.completed, day[step.column])
          if (completed === null) return null
          step.completed = completed
        }
      }
    }
  }
  if (!saw) return value.since === null ? { kind: 'before' } : typeof value.since === 'string' ? { kind: 'zero' } : { kind: 'missing' }
  const onboarding: OnboardingDetail = {
    done,
    steps: steps.map(step => ({
      step: step.step, name: step.name,
      viewed: step.sawView ? step.viewed : null,
      completed: step.completed,
      skipped: step.sawSkip ? step.skipped : null,
    })),
  }
  const total = login.pageOpens + login.successes + login.methods.code + login.methods.link
    + login.failures.code_wrong + login.failures.code_expired + login.failures.send_failed
    + login.entries.reduce((sum, entry) => sum + entry.clicks, 0)
    + onboarding.steps.reduce((sum, step) => sum + step.completed + (step.viewed ?? 0) + (step.skipped ?? 0), 0)
    + done
  const asOf = typeof value.asOf === 'string' && (isDay(value.asOf) || ISO.test(value.asOf)) ? value.asOf : null
  if (value.asOf != null && asOf === null) return null
  return total === 0 ? { kind: 'zero' } : { kind: 'ready', asOf, login, onboarding }
}

const SNAPSHOT_COLUMNS = ['day', 'login_page_opens', 'login_successes', 'onboarding_done', ...STEP_DEFS.map(def => def.column)]
const SNAPSHOT_DETAIL = ['login_methods', 'login_failures', 'login_entries', 'onboarding']

/** Only what this tab reads is checked for identifiers. A snapshot row also carries the day's top questions,
 * referrers and a `QQ` source kind (src/analytics/umami-summary.ts), which belong to other tabs. */
function readFields(day: unknown): unknown {
  if (!isRecord(day)) return day
  const picked: Record<string, unknown> = Object.fromEntries(SNAPSHOT_COLUMNS.filter(key => key in day).map(key => [key, day[key]]))
  const detail = day.json
  if (isRecord(detail)) picked.json = Object.fromEntries(SNAPSHOT_DETAIL.filter(key => key in detail).map(key => [key, detail[key]]))
  else if ('json' in day) picked.json = day.json
  return picked
}

export function parseSnapshot(value: unknown): SnapshotView | null {
  if (!isRecord(value)) return null
  const list = Array.isArray(value.items) ? value.items : Array.isArray(value.days) ? value.days : null
  const rows = list ?? [value]
  const { items: _items, days: _days, ...rest } = value
  const head = list ? rest : { since: value.since, asOf: value.asOf, available: value.available }
  if (leaksIdentifier(head) || rows.some(row => leaksIdentifier(readFields(row)))) return null
  if (value.available === false) return { kind: 'missing' }
  const since = value.since === undefined ? undefined : dayField(value.since)
  if (since === undefined && value.since !== undefined) return null
  if (since === null && !Array.isArray(value.days) && value.login_page_opens === undefined) return { kind: 'before' }
  return parseSnapshotDays(value)
}

function cell(value: string | number): string {
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function toCsv(rows: (string | number)[][]): string {
  return `\uFEFF${rows.map(row => row.map(cell).join(',')).join('\n')}\n`
}

export function kpiRows(metrics: UsersMetrics): (string | number)[][] {
  const line = (label: string, item: CountDelta) => [label, item.value, item.previous, compareText(item.value, item.previous)]
  return [
    ['指标', '本区间', '上一区间', '比较'],
    line('新账号', metrics.newAccounts),
    line('活跃账号', metrics.activeAccounts),
    line('注销', metrics.deleted),
    line('QQ 已绑定', metrics.bindings.bound),
    line('账号数', metrics.bindings.accounts),
    ['绑定率', percent(metrics.bindings.rate.value), percent(metrics.bindings.rate.previous), rateCompare(metrics.bindings.rate.value, metrics.bindings.rate.previous)],
    line('游客提问', metrics.guest.questions),
    line('游客触顶', metrics.guest.capHits),
    line('验证码发送', metrics.login.sends),
  ]
}

export function cohortRows(weeks: CohortWeek[]): (string | number)[][] {
  return [
    ['周', '活跃账号', '活跃说明', '新账号', '次周回访', '回访说明'],
    ...weeks.map(week => [week.week, week.active ?? '—', activeNote(week.active) ?? '', week.newAccounts, returnValue(week), returnNote(week) ?? '']),
  ]
}

export function loginRows(login: LoginDetail): (string | number)[][] {
  const clicks = login.entries.reduce((sum, entry) => sum + entry.clicks, 0)
  return [
    ['项目', '次数'],
    ['验证码登录', login.methods.code],
    ['邮件链接登录', login.methods.link],
    ['验证码不对', login.failures.code_wrong],
    ['验证码过期', login.failures.code_expired],
    ['邮件没发出去', login.failures.send_failed],
    ...login.entries.map(entry => [ENTRY_LABEL[entry.source], entry.clicks]),
    ['入口点击合计', clicks],
    ['打开登录页', login.pageOpens],
    ['登录成功', login.successes],
  ]
}

export function onboardingRows(detail: OnboardingDetail): (string | number)[][] {
  return [
    ['步骤', '看到', '完成', '跳过'],
    ...detail.steps.map(step => [STEP_LABEL[step.name], step.viewed ?? '—', step.completed, step.skipped ?? '—']),
    ['三步都完成', detail.done, '', ''],
  ]
}

export function usersMetricsUrl(from: string, to: string): string {
  return `/api/admin/metrics?${new URLSearchParams({ section: 'users', from, to })}`
}
export function usageStatsUrl(from: string, to: string): string {
  return `/api/usage-stats?${new URLSearchParams({ from, to })}`
}
export function snapshotUrl(from: string, to: string): string {
  return `/api/admin/analytics-snapshot?${new URLSearchParams({ from, to })}`
}
