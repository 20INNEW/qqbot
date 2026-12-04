import type { ReactNode } from 'react'
import type { ApiError } from '../api'
import { useResource } from '../use-resource'
import { MetricCard } from './MetricCard'
import { melbourneClock, melbourneDay } from './melbourne-time'
import { toCsv, type MetricsEmpty } from './metrics-client'
import {
  botName, crawlerCsv, crawlerGroups, errorPathCsv, errorPaths, isUsageCrawlers, isVerified, kindLine, usageAvailability,
  type CrawlerStats, type UsageCrawlers,
} from './traffic-crawlers'
import {
  isAnalyticsSnapshot, normalizeSnapshot, pageCsv, redactPath, snapshotAvailability, sourceCsv, summarizeSnapshot, SOURCE_BUCKETS,
  type AnalyticsSnapshot, type SnapshotWire,
} from './traffic-snapshot'

const CHART = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)']
const share = (part: number, whole: number) => whole ? `${Math.round((part / whole) * 100)}%` : '0%'
/** Start of that Melbourne calendar day. The card prints the civil clock, so UTC midnight would read 10:00 or 11:00. */
function dayStamp(day: string): string {
  const [year, month, date] = day.split('-').map(Number)
  const utcMidnight = Date.UTC(year, month - 1, date)
  for (const hours of [10, 11]) {
    const instant = new Date(utcMidnight - hours * 3_600_000)
    if (melbourneDay(instant) === day && melbourneClock(instant) === '00:00') return instant.toISOString()
  }
  return new Date(utcMidnight).toISOString()
}

type Hold = { loading: boolean; error: string | null; empty: MetricsEmpty | null }

function blocked(res: { data?: unknown; error?: ApiError; loading: boolean }, issue: string): Hold | null {
  if (res.loading) return { loading: true, error: null, empty: null }
  if (res.error?.status === 404) return { loading: false, error: null, empty: { kind: 'source-missing', since: null, issue } }
  if (res.error || !res.data) return { loading: false, error: res.error?.message ?? '服务返回了无法识别的数据，请稍后重试', empty: null }
  return null
}

function SourcesBody({ body, from, to }: { body: AnalyticsSnapshot; from: string; to: string }) {
  const availability = snapshotAvailability(body, to)
  const summary = summarizeSnapshot(body, from, to)
  const csv = { filename: `来源构成-${from}-${to}.csv`, text: toCsv(sourceCsv(summary.sources).headers, sourceCsv(summary.sources).rows) }
  const stamp = body.through ? dayStamp(body.through) : null
  if (availability === 'missing') return <MetricCard title="来源构成" asOf={null} loading={false} error={null} onRetry={() => {}} empty={{ kind: 'source-missing', since: null, issue: '1092' }} csv={null} />
  if (availability === 'before') return <MetricCard title="来源构成" asOf={body.since ? dayStamp(body.since) : null} loading={false} error={null} onRetry={() => {}} empty={{ kind: 'before-recording', since: body.since, issue: null }} csv={null} />
  if (summary.sources.total === 0) return <MetricCard title="来源构成" asOf={stamp} loading={false} error={null} onRetry={() => {}} empty={{ kind: 'zero', since: null, issue: null }} csv={null} />
  const max = Math.max(1, ...SOURCE_BUCKETS.map(bucket => summary.sources.byKind[bucket]))
  return <MetricCard title="来源构成" asOf={stamp} loading={false} error={null} onRetry={() => {}} empty={null} csv={csv}>
    <div className="mb-4 flex h-2 overflow-hidden rounded-full" aria-hidden="true">{SOURCE_BUCKETS.map((bucket, index) => {
      const count = summary.sources.byKind[bucket]
      return count ? <span key={bucket} className="h-2" style={{ width: `${(count / summary.sources.total) * 100}%`, background: CHART[index] }} /> : null
    })}</div>
    <ul className="space-y-2 text-sm">{SOURCE_BUCKETS.map((bucket, index) => {
      const count = summary.sources.byKind[bucket]
      return <li key={bucket} className="flex min-w-0 items-center gap-2">
        <span className="size-2 shrink-0 rounded-full" style={{ background: CHART[index] }} />
        <span className="w-16 shrink-0">{bucket}</span>
        <span className="h-2 min-w-0 rounded-full bg-[var(--chart-1)]" style={{ width: `${Math.max(count ? 4 : 0, (count / max) * 100)}%`, maxWidth: '46%' }} />
        <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{count} · {share(count, summary.sources.total)}</span>
      </li>
    })}</ul>
  </MetricCard>
}

function PagesBody({ body, from, to }: { body: AnalyticsSnapshot; from: string; to: string }) {
  const availability = snapshotAvailability(body, to)
  const pages = summarizeSnapshot(body, from, to).pages.filter(page => page.views > 0)
  const table = pageCsv(pages)
  const csv = { filename: `热门页面-${from}-${to}.csv`, text: toCsv(table.headers, table.rows) }
  const stamp = body.through ? dayStamp(body.through) : null
  if (availability === 'missing') return <MetricCard title="热门页面" asOf={null} loading={false} error={null} onRetry={() => {}} empty={{ kind: 'source-missing', since: null, issue: '1092' }} csv={null} />
  if (availability === 'before') return <MetricCard title="热门页面" asOf={body.since ? dayStamp(body.since) : null} loading={false} error={null} onRetry={() => {}} empty={{ kind: 'before-recording', since: body.since, issue: null }} csv={null} />
  if (!pages.length) return <MetricCard title="热门页面" asOf={stamp} loading={false} error={null} onRetry={() => {}} empty={{ kind: 'zero', since: null, issue: null }} csv={null} />
  return <MetricCard title="热门页面" asOf={stamp} loading={false} error={null} onRetry={() => {}} empty={null} csv={csv}>
    <table className="data-table">
      <thead><tr><th>路径</th><th className="w-16">浏览</th></tr></thead>
      <tbody>{pages.map(page => <tr key={page.path}>
        <td className="min-w-0"><span className="data-path break-all">{redactPath(page.path)}</span></td>
        <td>{page.views}</td>
      </tr>)}</tbody>
    </table>
  </MetricCard>
}

function CrawlersBody({ stats, since }: { stats: CrawlerStats; since: string | null }) {
  const availability = usageAvailability(since, stats.to)
  const table = crawlerCsv(stats.items)
  const csv = { filename: `爬虫-${stats.from}-${stats.to}.csv`, text: toCsv(table.headers, table.rows) }
  const stamp = dayStamp(stats.to)
  if (availability === 'missing') return <MetricCard title="爬虫" asOf={null} loading={false} error={null} onRetry={() => {}} empty={{ kind: 'source-missing', since: null, issue: '796' }} csv={null} />
  if (availability === 'before') return <MetricCard title="爬虫" asOf={since ? dayStamp(since) : null} loading={false} error={null} onRetry={() => {}} empty={{ kind: 'before-recording', since, issue: null }} csv={null} />
  if (!stats.items.length) return <MetricCard title="爬虫" asOf={stamp} loading={false} error={null} onRetry={() => {}} empty={{ kind: 'zero', since: null, issue: null }} csv={null} />
  return <MetricCard title="爬虫" asOf={stamp} loading={false} error={null} onRetry={() => {}} empty={null} csv={csv}>
    <table className="data-table" data-crawler-groups>
      <thead><tr><th>类别</th><th className="w-14">2xx</th><th className="w-14">4xx</th><th className="w-14">5xx</th><th className="data-col-secondary">出错按页面</th></tr></thead>
      <tbody>{crawlerGroups(stats.items).map(group => <tr key={group.label} data-crawler-group={group.verified ? 'verified' : 'unverified'}>
        <td className="min-w-0 font-medium">{group.label}</td>
        <td>{group.ok}</td>
        <td className={group.clientErrors ? 'text-destructive' : 'text-muted-foreground'}>{group.clientErrors}</td>
        <td className={group.serverErrors ? 'text-destructive' : 'text-muted-foreground'}>{group.serverErrors}</td>
        <td className="data-col-secondary min-w-0 text-xs leading-5 text-muted-foreground"><span className="line-clamp-3 break-all">{group.kindErrors.map(k => `${k.label} ${k.errors}`).join(' · ') || '—'}</span></td>
      </tr>)}</tbody>
    </table>
    <table className="data-table mt-4">
      <thead><tr><th className="w-[34%]">爬虫</th><th className="w-14">合计</th><th className="w-14">出错</th><th className="data-col-secondary">按页面</th></tr></thead>
      <tbody>{stats.items.map(bot => {
        const line = kindLine(bot)
        return <tr key={bot.bot}>
          <td className="min-w-0" title={bot.bot}><span className="block truncate">{botName(bot)}{isVerified(bot) ? '' : '（未认证）'}</span></td>
          <td className="font-medium">{bot.total}</td>
          <td className={bot.errors ? 'text-destructive' : 'text-muted-foreground'}>{bot.errors}</td>
          <td className="data-col-secondary min-w-0 text-xs leading-5 text-muted-foreground" title={line}><span className="line-clamp-3 break-all">{line}</span></td>
        </tr>
      })}</tbody>
    </table>
    <p className="mt-3 text-[11px] text-muted-foreground">出错是 4xx 和 5xx。某一类后面的「出错 N」是这一类里的次数。「冒充爬虫」是 User-Agent 像爬虫、但 Cloudflare 没有认证的请求，不计入上面各爬虫的成功率。</p>
  </MetricCard>
}

function ErrorsBody({ stats, since }: { stats: CrawlerStats; since: string | null }) {
  const availability = usageAvailability(since, stats.to)
  const rows = errorPaths(stats.items)
  const table = errorPathCsv(rows)
  const csv = { filename: `爬虫出错路径-${stats.from}-${stats.to}.csv`, text: toCsv(table.headers, table.rows) }
  const stamp = dayStamp(stats.to)
  if (availability === 'missing') return <MetricCard title="爬虫出错路径" asOf={null} loading={false} error={null} onRetry={() => {}} empty={{ kind: 'source-missing', since: null, issue: '796' }} csv={null} />
  if (availability === 'before') return <MetricCard title="爬虫出错路径" asOf={since ? dayStamp(since) : null} loading={false} error={null} onRetry={() => {}} empty={{ kind: 'before-recording', since, issue: null }} csv={null} />
  if (!rows.length) return <MetricCard title="爬虫出错路径" asOf={stamp} loading={false} error={null} onRetry={() => {}} empty={{ kind: 'zero', since: null, issue: null }} csv={null} />
  return <MetricCard title="爬虫出错路径" asOf={stamp} loading={false} error={null} onRetry={() => {}} empty={null} csv={csv}>
    <table className="data-table">
      <thead><tr><th className="w-24">分类</th><th>路径</th><th className="w-14">出错</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.kind}>
        <td>{row.label}</td>
        <td className="min-w-0"><span className="data-path break-all text-muted-foreground">{row.path}</span></td>
        <td className="text-destructive">{row.errors}</td>
      </tr>)}</tbody>
    </table>
  </MetricCard>
}

function SnapshotSlot({ from, to, ready, title, render }: {
  from: string
  to: string
  ready: boolean
  title: string
  render: (body: AnalyticsSnapshot) => ReactNode
}) {
  const url = ready ? `/api/admin/analytics-snapshot?${new URLSearchParams({ from, to })}` : null
  const res = useResource<SnapshotWire>(url, { validate: isAnalyticsSnapshot })
  if (!ready) return <MetricCard title={title} asOf={null} loading={false} error={null} onRetry={res.retry} empty={null} csv={null}><p className="text-sm text-muted-foreground mt-5">先选择起止日期。</p></MetricCard>
  const hold = blocked(res, '1092')
  if (hold) return <MetricCard title={title} asOf={null} onRetry={res.retry} csv={null} {...hold} />
  return <>{render(normalizeSnapshot(res.data as SnapshotWire))}</>
}

function UsageSlot({ from, to, ready, title, render }: {
  from: string
  to: string
  ready: boolean
  title: string
  render: (body: UsageCrawlers) => ReactNode
}) {
  const url = ready ? `/api/usage-stats?${new URLSearchParams({ from, to })}` : null
  const res = useResource<UsageCrawlers>(url, { validate: isUsageCrawlers })
  if (!ready) return <MetricCard title={title} asOf={null} loading={false} error={null} onRetry={res.retry} empty={null} csv={null}><p className="text-sm text-muted-foreground mt-5">先选择起止日期。</p></MetricCard>
  const hold = blocked(res, '796')
  if (hold) return <MetricCard title={title} asOf={null} onRetry={res.retry} csv={null} {...hold} />
  return <>{render(res.data as UsageCrawlers)}</>
}

/** 流量与爬虫 (#1099). Each card loads and retries on its own. The page chrome is #1091. */
export function TrafficTab({ from, to, ready }: { from: string; to: string; ready: boolean }) {
  return <div className="data-traffic" data-traffic-tab>
    <SnapshotSlot from={from} to={to} ready={ready} title="来源构成" render={body => <SourcesBody body={body} from={from} to={to} />} />
    <SnapshotSlot from={from} to={to} ready={ready} title="热门页面" render={body => <PagesBody body={body} from={from} to={to} />} />
    <UsageSlot from={from} to={to} ready={ready} title="爬虫" render={body => <CrawlersBody stats={body.crawlers} since={body.since} />} />
    <UsageSlot from={from} to={to} ready={ready} title="爬虫出错路径" render={body => <ErrorsBody stats={body.crawlers} since={body.since} />} />
  </div>
}
