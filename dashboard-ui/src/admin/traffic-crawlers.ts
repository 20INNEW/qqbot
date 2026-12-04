/** Crawler half of GET /api/usage-stats?from=&to= (#1090, #1084, #1099).
 * Counts only. `kindErrors` is 4xx+5xx inside that path kind. Kinds match
 * PAGE_KINDS; a kind this build does not name yet is shown as its token.
 */
import { isDay } from './melbourne-time.ts'
import { redactPath, type SnapshotAvailability } from './traffic-snapshot.ts'

/** Same order as PAGE_KINDS after #1084. `other` stays last. */
export const CRAWLER_KINDS = [
  'home', 'qa', 'answer', 'k', 'topics', 'sitemap', 'robots', 'llms',
  'trends', 'interviews', 'reports', 'about', 'search', 'login', 'account', 'bind', 'workspace', 'admin', 'updates', 'unsubscribe', 'u',
  'og', 'icon', 'mascot', 'probe', 'other',
] as const

const KIND_LABEL: Record<string, string> = {
  home: '首页', qa: '问答', answer: '答案', k: '精华', topics: '话题', sitemap: 'sitemap', robots: 'robots', llms: 'llms.txt',
  trends: '趋势', interviews: '面经', reports: '周报', about: '关于', search: '搜索', login: '登录', account: '账号', bind: '绑定', workspace: '工作台', admin: '后台', updates: '更新', unsubscribe: '退订', u: '贡献者',
  og: 'og 图', icon: '图标', mascot: '吉祥物', probe: '敏感文件探测', other: '其他',
}

/** Route the kind stands for. Not a stored URL: #1084 counts kinds, not full paths. */
const KIND_PATH: Record<string, string> = {
  home: '/', qa: '/qa', answer: '/a', k: '/k', topics: '/topics', sitemap: '/sitemap.xml', robots: '/robots.txt', llms: '/llms.txt',
  trends: '/trends', interviews: '/interviews', reports: '/reports', about: '/about', search: '/search', login: '/login', account: '/account', bind: '/account/bind', workspace: '/home', admin: '/admin', updates: '/updates', unsubscribe: '/unsubscribe', u: '/u/…',
  og: '/og.png', icon: '/favicon.ico', mascot: '/mail-mascot.png', probe: '敏感文件探测（不记路径）', other: '未归类路径',
}

const KIND = /^[a-z]{1,32}$/
const BOT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

export interface CrawlerBot {
  bot: string
  /** false: User-Agent looks like a crawler but Cloudflare did not verify it (#1506). Older builds omit it. */
  verified?: boolean
  statuses?: Partial<Record<'2xx' | '3xx' | '4xx' | '5xx', number>>
  total: number
  errors: number
  kinds: Partial<Record<string, number>>
  kindErrors?: Partial<Record<string, number>>
}

export interface CrawlerStats {
  from: string
  to: string
  items: CrawlerBot[]
}

export interface UsageCrawlers {
  since: string | null
  crawlers: CrawlerStats
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000_000

function isKindMap(value: unknown): value is Partial<Record<string, number>> {
  return isRecord(value) && Object.entries(value).every(([key, count]) => KIND.test(key) && isCount(count))
}

function isBot(value: unknown): value is CrawlerBot {
  if (!isRecord(value) || typeof value.bot !== 'string' || !BOT.test(value.bot)) return false
  if (!isCount(value.total) || !isCount(value.errors) || value.errors > value.total) return false
  if (!isKindMap(value.kinds)) return false
  if (value.kindErrors !== undefined && !isKindMap(value.kindErrors)) return false
  return true
}

/** Weeks are the account half of the same response. This tab only checks they are present. */
export function isUsageCrawlers(value: unknown): value is UsageCrawlers {
  if (!isRecord(value) || !Array.isArray(value.weeks) || !isRecord(value.crawlers)) return false
  const crawlers = value.crawlers
  if (typeof crawlers.from !== 'string' || !isDay(crawlers.from) || typeof crawlers.to !== 'string' || !isDay(crawlers.to)) return false
  if (!Array.isArray(crawlers.items) || !crawlers.items.every(isBot)) return false
  return value.since === null || (typeof value.since === 'string' && isDay(value.since))
}

export const kindLabel = (kind: string) => KIND_LABEL[kind] ?? kind
export const kindPath = (kind: string) => KIND_PATH[kind] ?? `/${kind}`

const kindOrder = (kind: string) => {
  const at = CRAWLER_KINDS.indexOf(kind as (typeof CRAWLER_KINDS)[number])
  return at === -1 ? CRAWLER_KINDS.length : at
}

export function kindLine(bot: CrawlerBot): string {
  const kinds = Object.keys(bot.kinds).filter(kind => bot.kinds[kind]).sort((a, b) => kindOrder(a) - kindOrder(b) || a.localeCompare(b))
  return kinds.map(kind => {
    const errors = bot.kindErrors?.[kind] ?? 0
    return errors ? `${kindLabel(kind)} ${bot.kinds[kind]}（出错 ${errors}）` : `${kindLabel(kind)} ${bot.kinds[kind]}`
  }).join(' · ')
}

export interface ErrorPath { kind: string; label: string; path: string; errors: number }

/** One row per kind that returned 4xx or 5xx. Errors with no kind split land on `other`. */
export function errorPaths(items: CrawlerBot[]): ErrorPath[] {
  const errors = new Map<string, number>()
  for (const item of items) {
    let split = 0
    for (const [kind, count] of Object.entries(item.kindErrors ?? {})) {
      if (!count) continue
      errors.set(kind, (errors.get(kind) ?? 0) + count)
      split += count
    }
    const rest = item.errors - split
    if (rest > 0) errors.set('other', (errors.get('other') ?? 0) + rest)
  }
  return [...errors.entries()]
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => ({ kind, label: kindLabel(kind), path: redactPath(kindPath(kind)), errors: count }))
    .sort((a, b) => b.errors - a.errors || a.label.localeCompare(b.label, 'zh'))
}

/** `since` null means the crawler table has never been written. `to` before `since` is before recording. */
export function usageAvailability(since: string | null, to: string): SnapshotAvailability {
  if (since === null) return 'missing'
  if (to < since) return 'before'
  return 'ok'
}

export function crawlerCsv(items: CrawlerBot[]): { headers: string[]; rows: string[][] } {
  return { headers: ['爬虫', '类别', '合计', '出错', '按页面'], rows: items.map(item => [botName(item), isVerified(item) ? '认证' : '冒充', String(item.total), String(item.errors), kindLine(item)]) }
}

export function errorPathCsv(rows: ErrorPath[]): { headers: string[]; rows: string[][] } {
  return { headers: ['分类', '路径', '出错'], rows: rows.map(row => [row.label, row.path, String(row.errors)]) }
}

/** #1506: stored name `unverified:<UA name>`. A build that omits `verified` is read from the prefix. */
export const isVerified = (bot: CrawlerBot) => bot.verified ?? !bot.bot.startsWith('unverified:')
export const botName = (bot: CrawlerBot) => bot.bot.replace(/^unverified:/, '')

export interface CrawlerGroup { verified: boolean; label: string; total: number; ok: number; clientErrors: number; serverErrors: number; kindErrors: Array<{ kind: string; label: string; errors: number }> }

/** Two groups, verified first: 2xx, 4xx, 5xx and the errors split by kind. A build without `statuses` counts 0. */
export function crawlerGroups(items: CrawlerBot[]): CrawlerGroup[] {
  return [true, false].map(verified => {
    const rows = items.filter(item => isVerified(item) === verified)
    const kinds = new Map<string, number>()
    for (const row of rows) for (const [kind, n] of Object.entries(row.kindErrors ?? {})) if (n) kinds.set(kind, (kinds.get(kind) ?? 0) + n)
    const sum = (key: '2xx' | '4xx' | '5xx') => rows.reduce((a, r) => a + (r.statuses?.[key] ?? 0), 0)
    return {
      verified, label: verified ? '认证爬虫' : '冒充爬虫 / 扫描',
      total: rows.reduce((a, r) => a + r.total, 0), ok: sum('2xx'), clientErrors: sum('4xx'), serverErrors: sum('5xx'),
      kindErrors: [...kinds].map(([kind, errors]) => ({ kind, label: kindLabel(kind), errors })).sort((a, b) => b.errors - a.errors || a.label.localeCompare(b.label, 'zh')),
    }
  })
}
