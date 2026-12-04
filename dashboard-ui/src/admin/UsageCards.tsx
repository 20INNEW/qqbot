import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { isObject } from '../api'
import { useResource } from '../use-resource'

/**
 * #796: admin trends cards from GET /api/usage-stats (src/accounts/usage-stats.ts). Counts only: no account,
 * email or QQ id is ever in the response. Weeks are Melbourne Mondays; recording starts when the feature ships.
 */
// Same set and order as PAGE_KINDS in src/accounts/usage-stats.ts (#1084).
type Kind = 'home' | 'qa' | 'answer' | 'k' | 'topics' | 'sitemap' | 'robots' | 'llms' | 'trends' | 'interviews' | 'reports' | 'about' | 'search' | 'login' | 'account' | 'bind' | 'workspace' | 'admin' | 'updates' | 'unsubscribe' | 'u' | 'og' | 'icon' | 'mascot' | 'probe' | 'other'
type Week = { week: string; active: number | null; newAccounts: number; returnedNextWeek: number | null }
type Bot = { bot: string; verified?: boolean; statuses?: Partial<Record<'2xx' | '3xx' | '4xx' | '5xx', number>>; total: number; errors: number; kinds: Partial<Record<Kind, number>>; kindErrors?: Partial<Record<Kind, number>> }
export type UsageStats = { since: string | null; weeks: Week[]; crawlers: { from: string; to: string; items: Bot[] } }

const KIND_LABEL: Record<Kind, string> = {
  home: '首页', qa: '问答', answer: '答案', k: '精华', topics: '话题', sitemap: 'sitemap', robots: 'robots', llms: 'llms.txt',
  trends: '趋势', interviews: '面经', reports: '周报', about: '关于', search: '搜索', login: '登录', account: '账号', bind: '绑定', workspace: '工作台', admin: '后台', updates: '更新', unsubscribe: '退订', u: '贡献者',
  og: 'og 图', icon: '图标', mascot: '吉祥物', probe: '敏感文件探测', other: '其他',
}
const KINDS = Object.keys(KIND_LABEL) as Kind[]
const kindText = (bot: Bot) => KINDS.filter(k => bot.kinds[k]).map(k => {
  const errors = bot.kindErrors?.[k] ?? 0
  return errors ? `${KIND_LABEL[k]} ${bot.kinds[k]}（出错 ${errors}）` : `${KIND_LABEL[k]} ${bot.kinds[k]}`
}).join(' · ')
const isUsage = (v: unknown): v is UsageStats => isObject(v) && Array.isArray((v as UsageStats).weeks) && isObject((v as UsageStats).crawlers) && Array.isArray((v as UsageStats).crawlers.items)
const isVerified = (b: Bot) => b.verified ?? !b.bot.startsWith('unverified:')
const groups = (items: Bot[]) => [true, false].map(verified => {
  const rows = items.filter(b => isVerified(b) === verified)
  const sum = (k: '2xx' | '4xx' | '5xx') => rows.reduce((a, b) => a + (b.statuses?.[k] ?? 0), 0)
  const kinds = KINDS.map(k => [k, rows.reduce((a, b) => a + (b.kindErrors?.[k] ?? 0), 0)] as const).filter(([, n]) => n)
  return { verified, label: verified ? '认证爬虫' : '冒充爬虫 / 扫描', ok: sum('2xx'), c4: sum('4xx'), c5: sum('5xx'), kinds: kinds.map(([k, n]) => `${KIND_LABEL[k]} ${n}`).join(' · ') || '—' }
})
const short = (day: string) => day.slice(5).replace('-', '/')
const pct = (n: number, d: number) => `${Math.round((n / d) * 100)}%`
const sinceNote = (since: string | null) => since ? `（${since} 起记录）` : ''
/** Weeks before account_days existed have no active count. New accounts still come from users.created_at. */
const activeDashTitle = (since: string | null) => `此周早于账号活跃记录${sinceNote(since)}`
/** returnedNextWeek stays null until the following week has ended, and also before recording covered that week. */
const returnDashTitle = (current: boolean, since: string | null) => current ? '下一周还没过完' : `次周早于账号活跃记录${sinceNote(since)}`

function Dash({ title }: { title: string }) {
  return <span className="cursor-help text-muted-foreground" title={title}>—</span>
}

export function UsageCards({ revision }: { revision?: number }) {
  const res = useResource<UsageStats>('/api/usage-stats', { revision, validate: isUsage })
  if (res.loading) return <div className="mt-6 grid min-w-0 gap-5 lg:grid-cols-2"><Skeleton className="h-64" /><Skeleton className="h-64" /></div>
  // Accounts switched off (404) or a failed read: the trends page above still stands on its own.
  if (!res.data) return res.error ? <p className="text-xs text-muted-foreground mt-6">账号和爬虫统计暂不可用。<Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={res.retry}>重试</Button></p> : null
  return <div className="mt-6 grid min-w-0 gap-5 lg:grid-cols-2"><AccountsCard data={res.data} /><CrawlersCard data={res.data} /></div>
}

function AccountsCard({ data }: { data: UsageStats }) {
  const weeks = data.weeks
  const lastDone = weeks.slice(0, -1).at(-1)
  const cohort = [...weeks].reverse().find(w => w.returnedNextWeek !== null && w.newAccounts > 0)
  const max = Math.max(1, ...weeks.map(w => w.active ?? 0))
  const current = weeks.length - 1
  return <Card className="min-w-0"><CardContent className="p-6">
    <h2 className="font-semibold">账号回访</h2>
    <p className="text-xs text-muted-foreground mt-2">登录账号按周去重 · 墨尔本时间，周一起算 · {data.since ? `${data.since} 起记录` : '还没有记录'}</p>
    <p className="mt-1 text-[11px] leading-5 text-muted-foreground">「—」：此周早于账号活跃记录{sinceNote(data.since)}；次周回访要等下一周过完。</p>
    <div className="grid grid-cols-2 gap-4 my-5">
      <div><p className="text-xs text-muted-foreground mb-2">上周活跃账号</p><p className="text-3xl font-semibold tabular-nums">{lastDone?.active ?? <Dash title={activeDashTitle(data.since)} />}</p></div>
      <div><p className="text-xs text-muted-foreground mb-2">新账号次周回访率</p><p className="text-3xl font-semibold tabular-nums">{cohort ? pct(cohort.returnedNextWeek!, cohort.newAccounts) : <Dash title="次周回访要等下一周过完" />}</p>{cohort && <p className="text-[11px] text-muted-foreground mt-1">{short(cohort.week)} 那周注册 {cohort.newAccounts} 个，次周回来 {cohort.returnedNextWeek} 个</p>}</div>
    </div>
    <div className="min-w-0 overflow-x-auto"><table className="w-full text-sm tabular-nums">
      <thead><tr className="text-xs text-muted-foreground text-left"><th className="font-normal py-1.5">周</th><th className="font-normal py-1.5 w-2/5">活跃账号</th><th className="font-normal py-1.5 text-right">新账号</th><th className="font-normal py-1.5 pl-3 text-right">次周回访</th></tr></thead>
      <tbody>{weeks.map((w, i) => <tr key={w.week} className="border-t">
        <td className="py-1.5 whitespace-nowrap">{short(w.week)}{i === current && <span className="text-[11px] text-muted-foreground ml-1">本周</span>}</td>
        <td className="py-1.5"><div className="flex items-center gap-2">{w.active === null ? <Dash title={activeDashTitle(data.since)} /> : <><span className="h-2 rounded-full bg-[var(--chart-1)]" style={{ width: `${Math.max(2, (w.active / max) * 100)}%`, maxWidth: '70%' }} /><span>{w.active}</span></>}</div></td>
        <td className="py-1.5 text-right">{w.newAccounts}</td>
        <td className="py-1.5 pl-3 text-right whitespace-nowrap">{w.returnedNextWeek === null ? <Dash title={returnDashTitle(i === current, data.since)} /> : w.newAccounts ? `${w.returnedNextWeek} · ${pct(w.returnedNextWeek, w.newAccounts)}` : '0'}</td>
      </tr>)}</tbody>
    </table></div>
  </CardContent></Card>
}

function CrawlersCard({ data }: { data: UsageStats }) {
  const { items, from, to } = data.crawlers
  return <Card className="min-w-0"><CardContent className="p-6">
    <h2 className="font-semibold">搜索引擎和 AI 爬虫</h2>
    <p className="text-xs text-muted-foreground mt-2">近 7 天抓取次数（{short(from)}–{short(to)}）· 按 User-Agent 识别，不计接口和 /assets</p>
    {items.length ? <div className="mt-5 w-full min-w-0 max-w-full overflow-hidden"><table className="mb-4 w-full table-fixed text-sm tabular-nums" data-crawler-groups>
      <thead><tr className="text-xs text-muted-foreground text-left"><th className="font-normal py-1.5">类别</th><th className="w-12 font-normal py-1.5 px-2 text-right">2xx</th><th className="w-12 font-normal py-1.5 px-2 text-right">4xx</th><th className="w-12 font-normal py-1.5 px-2 text-right">5xx</th><th className="font-normal py-1.5 pl-2">出错按页面</th></tr></thead>
      <tbody>{groups(items).map(g => <tr key={g.label} className="border-t align-top" data-crawler-group={g.verified ? 'verified' : 'unverified'}>
        <td className="py-2 pr-2 font-medium">{g.label}</td><td className="py-2 px-2 text-right">{g.ok}</td>
        <td className={`py-2 px-2 text-right ${g.c4 ? 'text-destructive' : 'text-muted-foreground'}`}>{g.c4}</td>
        <td className={`py-2 px-2 text-right ${g.c5 ? 'text-destructive' : 'text-muted-foreground'}`}>{g.c5}</td>
        <td className="min-w-0 py-2 pl-2 text-xs leading-5 text-muted-foreground"><span className="line-clamp-2 max-w-full [overflow-wrap:anywhere]">{g.kinds}</span></td>
      </tr>)}</tbody>
    </table><table className="w-full table-fixed text-sm tabular-nums">
      <thead><tr className="text-xs text-muted-foreground text-left"><th className="w-[34%] font-normal py-1.5">爬虫</th><th className="w-14 font-normal py-1.5 px-2 text-right">合计</th><th className="w-12 font-normal py-1.5 px-2 text-right">出错</th><th className="font-normal py-1.5 pl-2">按页面</th></tr></thead>
      <tbody>{items.map(b => {
        const line = kindText(b)
        return <tr key={b.bot} className="border-t align-top">
          <td className="min-w-0 py-2 pr-2" title={b.bot}><span className="block max-w-full truncate">{b.bot.replace(/^unverified:/, '')}{isVerified(b) ? '' : '（未认证）'}</span></td>
          <td className="py-2 px-2 text-right font-medium">{b.total}</td>
          <td className={`py-2 px-2 text-right ${b.errors ? 'text-destructive' : 'text-muted-foreground'}`}>{b.errors}</td>
          <td className="min-w-0 overflow-hidden py-2 pl-2 text-xs leading-5 text-muted-foreground" title={line}><span className="line-clamp-2 max-w-full [overflow-wrap:anywhere]">{line}</span></td>
        </tr>
      })}</tbody>
    </table></div> : <p className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">近 7 天还没有识别到爬虫抓取。</p>}
    <p className="text-[11px] text-muted-foreground mt-3">出错是 4xx 和 5xx。某一类后面的「出错 N」是这一类里的次数。</p>
  </CardContent></Card>
}
