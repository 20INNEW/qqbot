// 「系统健康」cards on the admin 数据 page (#1098). The tab strip and the range
// belong to DataPage (#1091). These cards only read section=health and section=ops.
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { MetricCard } from './MetricCard'
import { deltaText, emptyCopy, type MetricNumber, type MetricsEmpty } from './metrics-client'
import { useSection } from './use-section'
import { isHealthWire, isOpsDetailWire, normalizeHealth, normalizeHealthOps } from './wire'
import {
  alertsCsv, deliveryLabel, mailCsv, quarantineCsv, reasonLabel, reportsCsv,
  statusLabel, trendCsv, windowAbnormal,
  type HealthMetrics, type HealthOps, type ReportWindow, type TrendPoint, type TrendSide,
} from './health'

function shortDay(day: string) {
  return day.slice(5).replace('-', '/')
}

function countOf(value: number, previous: number | null): MetricNumber {
  return { value, previous }
}

function Kpi({ label, metric, missing }: { label: string; metric: MetricNumber | null; missing?: string }) {
  if (!metric || metric.value == null) {
    return <div className="min-w-0"><p className="text-xs text-muted-foreground">{label}</p><p className="text-lg font-medium mt-1">{missing ?? '—'}</p></div>
  }
  return <div className="min-w-0">
    <p className="text-xs text-muted-foreground">{label}</p>
    <p className="text-3xl font-semibold tracking-tight tabular-nums mt-1">{metric.value.toLocaleString('zh-CN')}</p>
    <p className="text-xs text-muted-foreground mt-1">环比 {deltaText(metric, 'count')}</p>
  </div>
}

function TrendBars({ points }: { points: TrendPoint[] }) {
  const sum = (point: TrendPoint) => point.failed + point.timeout + (point.fallback ?? 0)
  const max = Math.max(1, ...points.map(sum))
  return <ul className="mt-4">
    {points.map(point => {
      const total = sum(point)
      const width = (n: number) => `${(n / max) * 100}%`
      return <li key={point.day} className="py-2 border-t min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm tabular-nums">
          <span className="text-xs text-muted-foreground">{shortDay(point.day)}</span>
          <span>失败 {point.failed}</span>
          <span>超时 {point.timeout}</span>
          <span>备用 {point.fallback === null ? '没有记录' : point.fallback}</span>
        </div>
        <div className="mt-1.5 h-1.5 rounded-full bg-muted overflow-hidden flex" aria-hidden="true">
          {total > 0 && <>
            <span className="h-full bg-[var(--chart-3)]" style={{ width: width(point.failed) }} />
            <span className="h-full bg-[var(--chart-5)]" style={{ width: width(point.timeout) }} />
            <span className="h-full bg-[var(--chart-1)]" style={{ width: width(point.fallback ?? 0) }} />
          </>}
        </div>
      </li>
    })}
  </ul>
}

function SeriesNote({ empty }: { empty: MetricsEmpty }) {
  return <p className="text-sm text-muted-foreground mt-4">{emptyCopy(empty)}</p>
}

function Side({ label, side }: { label: string; side: TrendSide }) {
  const total = (side.failed.value ?? 0) + (side.timeout.value ?? 0) + (side.fallback?.value ?? 0)
  return <div className="min-w-0 mt-5">
    <h3 className="text-sm font-medium">{label}</h3>
    {side.empty ? <SeriesNote empty={side.empty} /> : <>
      <div className="data-kpis">
        <Kpi label="失败" metric={side.failed} />
        <Kpi label="超时" metric={side.timeout} />
        <Kpi label="备用切换" metric={side.fallback?.value == null ? null : side.fallback} missing="没有这项记录" />
      </div>
      {side.daily.length ? <TrendBars points={side.daily} /> : <p className="text-sm text-muted-foreground">没有按日拆分，上面是整个区间的合计。</p>}
      {total === 0 && <SeriesNote empty={{ kind: 'zero', since: null, issue: null }} />}
    </>}
  </div>
}

function TrendCard({ data, error, loading, onRetry }: { data?: HealthMetrics; error: string | null; loading: boolean; onRetry: () => void }) {
  const metrics = data?.metrics
  const csv = data && metrics ? { filename: `health-trend-${data.from}-${data.to}.csv`, text: trendCsv(data) } : null
  return <MetricCard title="失败、超时和备用切换" asOf={data?.asOf ?? null} loading={loading} error={error ?? null} onRetry={onRetry} empty={data?.empty ?? null} csv={csv}>
    {metrics && <>
      <p className="text-[11px] text-muted-foreground">网页和群聊两端。备用切换是换到备用模型的次数。对比 {shortDay(data.previousFrom)} 至 {shortDay(data.previousTo)}。橙色是失败，灰紫是超时，蓝色是备用切换。</p>
      <Side label="网页" side={metrics.web} />
      <Side label="群聊" side={metrics.group} />
    </>}
  </MetricCard>
}

function AlertsCard({ data, error, loading, onRetry }: { data?: HealthMetrics; error: string | null; loading: boolean; onRetry: () => void }) {
  const alerts = data?.metrics?.alerts
  const csv = data ? { filename: `health-alerts-${data.from}-${data.to}.csv`, text: alertsCsv(data) } : null
  const quiet = alerts && !alerts.empty && alerts.ingestFailures.value === 0 && alerts.mentionOpen.value === 0
  return <MetricCard title="告警状态" asOf={data?.asOf ?? null} loading={loading} error={error ?? null} onRetry={onRetry} empty={data?.empty ?? alerts?.empty ?? null} csv={csv}>
    {alerts && !alerts.empty && <>
      <p className="text-[11px] text-muted-foreground">当前计数，不是这一段里新增的次数。</p>
      <div className="data-kpis">
        <Kpi label="接入失败" metric={alerts.ingestFailures} />
        <Kpi label="提及告警" metric={alerts.mentionOpen} />
      </div>
      {quiet && <SeriesNote empty={{ kind: 'zero', since: null, issue: null }} />}
    </>}
  </MetricCard>
}

function ReportsCard({ data, error, loading, onRetry }: { data?: HealthOps; error: string | null; loading: boolean; onRetry: () => void }) {
  const metrics = data?.metrics
  const csv = data && metrics ? { filename: `health-reports-${data.from}-${data.to}.csv`, text: reportsCsv(data) } : null
  const runs = metrics?.runs
  const abnormal = metrics ? metrics.windows.filter(windowAbnormal).length : 0
  const published = metrics ? metrics.windows.filter(row => row.published).length : 0
  const none = metrics && metrics.windows.length === 0 && !runs?.total ? { kind: 'zero' as const, since: null, issue: null } : null
  return <MetricCard title="报告窗口" asOf={data?.asOf ?? null} loading={loading} error={error ?? null} onRetry={onRetry} empty={data?.empty ?? none} csv={none ? null : csv}>
    {metrics && metrics.windows.length === 0 && runs && runs.total > 0 && <>
      <p className="text-[11px] text-muted-foreground">日报和周报有没有生成、通过、发出。逐个窗口的明细后端暂时没有提供。</p>
      <div className="data-kpis">
        <Kpi label="窗口" metric={countOf(runs.total, metrics.previousWindows)} />
        <Kpi label="需要查看" metric={countOf(runs.abnormal, metrics.previousAbnormal)} />
        <Kpi label="已发布" metric={countOf(runs.published, metrics.previousPublished)} />
      </div>
    </>}
    {metrics && metrics.windows.length > 0 && <>
      <p className="text-[11px] text-muted-foreground">日报和周报有没有生成、通过、发出。</p>
      <div className="data-kpis">
        <Kpi label="窗口" metric={countOf(metrics.windows.length, metrics.previousWindows)} />
        <Kpi label="需要查看" metric={countOf(abnormal, metrics.previousAbnormal)} />
        <Kpi label="已发布" metric={countOf(published, metrics.previousPublished)} />
      </div>
      <div className="mt-4 overflow-x-auto"><table className="data-table">
        <thead><tr>
          <th>类型</th><th>日期</th><th>状态</th>
          <th className="data-col-secondary">原因</th>
          <th className="data-col-secondary">发布</th>
          <th>发送</th>
        </tr></thead>
        <tbody>{metrics.windows.map(row => <ReportRow key={`${row.kind}-${row.from}-${row.to}-${row.status}-${row.delivery}`} row={row} />)}</tbody>
      </table></div>
    </>}
  </MetricCard>
}

function ReportRow({ row }: { row: ReportWindow }) {
  const bad = windowAbnormal(row)
  return <tr>
    <td>{row.kind === 'daily' ? '日报' : '周报'}</td>
    <td>{row.from === row.to ? shortDay(row.from) : `${shortDay(row.from)}–${shortDay(row.to)}`}</td>
    <td>{bad ? <Badge variant="destructive">{statusLabel(row.status)}</Badge> : statusLabel(row.status)}</td>
    <td className="data-col-secondary">{reasonLabel(row.reason)}</td>
    <td className="data-col-secondary">{row.published ? '已发布' : '未发布'}</td>
    <td className={row.delivery === 'failed' || row.delivery === 'unknown' ? 'text-destructive' : ''}>{deliveryLabel(row.delivery)}</td>
  </tr>
}

function MailCard({ data, error, loading, onRetry }: { data?: HealthOps; error: string | null; loading: boolean; onRetry: () => void }) {
  const mail = data?.metrics?.mail
  const csv = data ? { filename: `health-mail-${data.from}-${data.to}.csv`, text: mailCsv(data) } : null
  return <MetricCard title="邮件发送失败" asOf={data?.asOf ?? null} loading={loading} error={error ?? null} onRetry={onRetry} empty={data?.empty ?? mail?.empty ?? null} csv={csv}>
    {mail && !mail.empty && <>
      <p className="text-[11px] text-muted-foreground">这一段里的发送结果。</p>
      <div className="data-kpis">
        <Kpi label="发送失败" metric={mail.failed} />
        <Kpi label="已发送" metric={mail.sent} />
        <Kpi label="发送中" metric={mail.sending} />
      </div>
      {mail.failed.value === 0 && <SeriesNote empty={{ kind: 'zero', since: null, issue: null }} />}
    </>}
  </MetricCard>
}

function QuarantineCard({ data, error, loading, onRetry }: { data?: HealthOps; error: string | null; loading: boolean; onRetry: () => void }) {
  const quarantine = data?.metrics?.quarantine
  const csv = data ? { filename: `health-quarantine-${data.from}-${data.to}.csv`, text: quarantineCsv(data) } : null
  return <MetricCard title="审核隔离" asOf={data?.asOf ?? null} loading={loading} error={error ?? null} onRetry={onRetry} empty={data?.empty ?? quarantine?.empty ?? null} csv={csv}>
    {quarantine && !quarantine.empty && <>
      <p className="text-[11px] text-muted-foreground">这一段新隔离的数量。</p>
      <div className="mt-4"><Kpi label="新隔离" metric={quarantine.count} /></div>
      {quarantine.count.value === 0 && <SeriesNote empty={{ kind: 'zero', since: null, issue: null }} />}
    </>}
  </MetricCard>
}

function RefreshLine({ text, onRetry }: { text: string; onRetry: () => void }) {
  return <p className="text-xs text-muted-foreground">{text}<Button variant="link" size="sm" className="h-auto p-0 ml-2 text-xs" onClick={onRetry}>重试</Button></p>
}

export function HealthTab({ from, to, ready }: { from: string; to: string; ready: boolean }) {
  const health = useSection('health', from, to, ready, isHealthWire, normalizeHealth)
  const ops = useSection('ops', from, to, ready, isOpsDetailWire, normalizeHealthOps)
  if (!ready) return <p className="text-sm text-muted-foreground">先选择起止日期。</p>
  const healthError = health.error?.message ?? (!health.loading && !health.data ? '没有读到系统健康。' : null)
  const opsError = ops.error?.message ?? (!ops.loading && !ops.data ? '没有读到报告和邮件。' : null)
  return <div className="data-stack">
    {health.refreshError && <RefreshLine text="趋势和告警刷新失败，仍显示上次的数字。" onRetry={health.retry} />}
    {ops.refreshError && <RefreshLine text="报告、邮件和隔离刷新失败，仍显示上次的数字。" onRetry={ops.retry} />}
    <TrendCard data={health.data} error={healthError} loading={health.loading} onRetry={health.retry} />
    <div className="data-health-row">
      <AlertsCard data={health.data} error={healthError} loading={health.loading} onRetry={health.retry} />
      <MailCard data={ops.data} error={opsError} loading={ops.loading} onRetry={ops.retry} />
      <QuarantineCard data={ops.data} error={opsError} loading={ops.loading} onRetry={ops.retry} />
    </div>
    <ReportsCard data={ops.data} error={opsError} loading={ops.loading} onRetry={ops.retry} />
  </div>
}
