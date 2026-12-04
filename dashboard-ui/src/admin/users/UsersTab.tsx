import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import type { ApiError } from '../../api'
import { useResource } from '../../use-resource'
import {
  ENTRY_LABEL, FAILURE_LABEL, STEP_LABEL, activeNote, cohortEmpty, cohortRows, compareText, kpiRows, loginRows,
  melbourneStamp, metricsView, onboardingRows, parseCohort, parseMetrics, parseSnapshot, percent,
  rateCompare, returnNote, returnValue, toCsv, usageStatsUrl, usersMetricsUrl, snapshotUrl,
  type Cohort, type EntrySource, type LoginDetail, type MetricsView, type OnboardingDetail,
  type SnapshotView, type UsersMetrics,
} from './users-metrics'

/**
 * #1094. Counts only: an account, an email or a QQ number never reaches the page.
 * The time range and the tab bar belong to the #1091 data page. This tab reads
 * section=users (#1088), the weekly cohort (#1090), and the nightly snapshot (#1092).
 * A 404 is the「数据源还没有写入」state.
 */

type EmptyKind = 'zero' | 'before' | 'missing'

function download(filename: string, csv: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

function DataCard({ title, hint, action, children }: { title: string; hint: string; action?: ReactNode; children: ReactNode }) {
  return <Card data-card={title}><CardContent className="p-6">
    <div className="flex items-start justify-between gap-3">
      <h2 className="font-semibold">{title}</h2>
      {action}
    </div>
    <p className="text-xs text-muted-foreground mt-2">{hint}</p>
    {children}
  </CardContent></Card>
}

function EmptyCopy({ kind, issue, detail }: { kind: EmptyKind; issue?: number; detail?: string }) {
  const text = kind === 'zero' ? '这个区间里是 0。' : kind === 'before' ? '功能上线前没有记录。' : `数据源还没有写入（#${issue}）。`
  return <p className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">{text}{detail ? ` ${detail}` : ''}</p>
}

function Failed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <p className="text-sm text-muted-foreground mt-5">{message} <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onRetry}>重试</Button></p>
}

function CardBody({ loading, error, issue, detail, empty, onRetry, children }: {
  loading: boolean; error?: ApiError; issue: number; detail?: string; empty: EmptyKind | null; onRetry: () => void; children: ReactNode
}) {
  if (loading) return <Skeleton className="h-40 mt-5" />
  if (error?.status === 404) return <EmptyCopy kind="missing" issue={issue} detail={detail} />
  if (error) return <Failed message={error.message} onRetry={onRetry} />
  if (empty === 'missing') return <EmptyCopy kind="missing" issue={issue} detail={detail} />
  if (empty) return <EmptyCopy kind={empty} />
  return children
}

function ExportButton({ filename, rows }: { filename: string; rows: (string | number)[][] }) {
  return <Button variant="outline" size="sm" onClick={() => download(filename, toCsv(rows))}>导出</Button>
}

function Kpi({ label, value, note }: { label: string; value: string; note: string }) {
  return <div>
    <p className="text-xs text-muted-foreground mb-2">{label}</p>
    <p className="text-3xl font-semibold tabular-nums">{value}</p>
    <p className="text-[11px] text-muted-foreground mt-1">{note}</p>
  </div>
}

function AccountsCard({ view, loading, error, onRetry }: { view?: MetricsView; loading: boolean; error?: ApiError; onRetry: () => void }) {
  const ready = view?.kind === 'ready' ? view.metrics : undefined
  return <DataCard title="账号" hint="只有计数。账号按墨尔本日期；游客提问和触顶按上海日期；验证码发送只留近 2 天（UTC）。" action={ready && <ExportButton filename="用户与留存-账号.csv" rows={kpiRows(ready)} />}>
    <CardBody loading={loading} error={error} issue={1088} empty={view && view.kind !== 'ready' ? view.kind : null} onRetry={onRetry}>
      {ready && <AccountNumbers metrics={ready} />}
    </CardBody>
  </DataCard>
}

function AccountNumbers({ metrics }: { metrics: UsersMetrics }) {
  const { bindings, guest, login } = metrics
  const bindingNote = bindings.accounts.value === 0
    ? '还没有账号'
    : `${rateCompare(bindings.rate.value, bindings.rate.previous)} · 已绑定 ${bindings.bound.value} / ${bindings.accounts.value}`
  return <div className="grid grid-cols-2 gap-4 mt-5 lg:grid-cols-4">
    <Kpi label="新账号" value={String(metrics.newAccounts.value)} note={compareText(metrics.newAccounts.value, metrics.newAccounts.previous)} />
    <Kpi label="活跃账号" value={String(metrics.activeAccounts.value)} note={compareText(metrics.activeAccounts.value, metrics.activeAccounts.previous)} />
    <Kpi label="注销" value={String(metrics.deleted.value)} note={compareText(metrics.deleted.value, metrics.deleted.previous)} />
    <Kpi label="QQ 绑定率" value={percent(bindings.rate.value)} note={bindingNote} />
    <Kpi label="游客提问" value={String(guest.questions.value)} note={compareText(guest.questions.value, guest.questions.previous)} />
    <Kpi label="触顶次数" value={String(guest.capHits.value)} note={`${compareText(guest.capHits.value, guest.capHits.previous)} · 额度 ${guest.limit}`} />
    <Kpi label="验证码发送" value={String(login.sends.value)} note={compareText(login.sends.value, login.sends.previous)} />
  </div>
}

function CohortCard({ cohort, loading, error, onRetry }: { cohort?: Cohort; loading: boolean; error?: ApiError; onRetry: () => void }) {
  const empty = cohort ? cohortEmpty(cohort) : null
  const weeks = empty ? undefined : cohort?.weeks
  return <DataCard title="按周回访" hint={`登录账号按周去重 · 墨尔本时间，周一起算 · ${cohort?.since ? `${cohort.since} 起记录` : '还没有记录'}。「—」表示记录开始前，或次周还没过完。`} action={weeks && <ExportButton filename="用户与留存-回访.csv" rows={cohortRows(weeks)} />}>
    <CardBody loading={loading} error={error} issue={1090} empty={empty} onRetry={onRetry}>
      {weeks && <div className="overflow-x-auto mt-5"><table className="w-full text-sm tabular-nums">
        <thead><tr className="text-xs text-muted-foreground text-left">
          <th className="font-normal py-1.5">周</th>
          <th className="font-normal py-1.5">活跃账号</th>
          <th className="font-normal py-1.5 text-right hidden sm:table-cell">新账号</th>
          <th className="font-normal py-1.5 pl-3 text-right">次周回访</th>
        </tr></thead>
        <tbody>{(() => {
          const max = Math.max(1, ...weeks.map(item => item.active ?? 0))
          return weeks.map(week => {
          const active = activeNote(week.active)
          const returned = returnNote(week)
          return <tr key={week.week} className="border-t">
            <td className="py-1.5 whitespace-nowrap">{week.week.slice(5).replace('-', '/')}</td>
            <td className="py-1.5">{active
              ? <span className="text-muted-foreground">— <span className="text-[11px] whitespace-normal">{active}</span></span>
              : <span className="flex items-center gap-2"><span className="h-2 rounded-full bg-[var(--chart-1)]" style={{ width: `${Math.max(2, ((week.active ?? 0) / max) * 100)}%`, maxWidth: '70%' }} /><span>{week.active}</span></span>}</td>
            <td className="py-1.5 text-right hidden sm:table-cell">{week.newAccounts}</td>
            <td className="py-1.5 pl-3 text-right">{returned
              ? <span className="text-muted-foreground whitespace-normal">— <span className="text-[11px]">{returned}</span></span>
              : returnValue(week)}</td>
          </tr>
          })
        })()}</tbody>
      </table></div>}
    </CardBody>
  </DataCard>
}

function LoginCard({ view, loading, error, onRetry }: { view?: SnapshotView; loading: boolean; error?: ApiError; onRetry: () => void }) {
  const login = view?.kind === 'ready' ? view.login : undefined
  return <DataCard title="登录" hint="方式和失败原因、入口到登录成功。来自每晚快照，只计次数。" action={login && <ExportButton filename="用户与留存-登录.csv" rows={loginRows(login)} />}>
    <CardBody loading={loading} error={error} issue={1092} detail="登录方式和新人引导来自每晚快照。" empty={view && view.kind !== 'ready' ? view.kind : null} onRetry={onRetry}>
      {login && <LoginBody login={login} />}
    </CardBody>
  </DataCard>
}

function CountLine({ label, value }: { label: string; value: number }) {
  return <div className="flex items-center justify-between gap-3 border-t py-1.5"><span>{label}</span><span className="tabular-nums">{value}</span></div>
}

function LoginBody({ login }: { login: LoginDetail }) {
  const clicks = login.entries.reduce((sum, entry) => sum + entry.clicks, 0)
  const opened = login.pageOpens ? Math.round((login.successes / login.pageOpens) * 100) : null
  return <div className="mt-5 text-sm">
    <p className="text-xs text-muted-foreground mb-2">登录方式</p>
    <CountLine label="验证码" value={login.methods.code} />
    <CountLine label="邮件链接" value={login.methods.link} />
    <p className="text-xs text-muted-foreground mt-4 mb-2">失败原因</p>
    {(Object.keys(FAILURE_LABEL) as (keyof typeof FAILURE_LABEL)[]).map(key => <CountLine key={key} label={FAILURE_LABEL[key]} value={login.failures[key]} />)}
    <p className="text-xs text-muted-foreground mt-4 mb-2">入口转化</p>
    {login.entries.map(entry => <CountLine key={entry.source} label={ENTRY_LABEL[entry.source as EntrySource]} value={entry.clicks} />)}
    <p className="text-[11px] text-muted-foreground mt-3">入口点击 {clicks} · 打开登录页 {login.pageOpens} · 登录成功 {login.successes}{opened === null ? '' : `（占打开登录页 ${opened}%）`}</p>
  </div>
}

function OnboardingCard({ view, loading, error, onRetry }: { view?: SnapshotView; loading: boolean; error?: ApiError; onRetry: () => void }) {
  const detail = view?.kind === 'ready' ? view.onboarding : undefined
  return <DataCard title="新人引导" hint="三步：认识、第一次提问、绑定 QQ。同一步的同一种动作只计一次。快照还没有时这里留空。" action={detail && <ExportButton filename="用户与留存-引导.csv" rows={onboardingRows(detail)} />}>
    <CardBody loading={loading} error={error} issue={1092} detail="登录方式和新人引导来自每晚快照。" empty={view && view.kind !== 'ready' ? view.kind : null} onRetry={onRetry}>
      {detail && <OnboardingBody detail={detail} />}
    </CardBody>
  </DataCard>
}

function OnboardingBody({ detail }: { detail: OnboardingDetail }) {
  const max = Math.max(1, ...detail.steps.map(step => step.viewed ?? step.completed))
  return <div className="mt-5">
    <table className="w-full text-sm tabular-nums">
      <thead><tr className="text-xs text-muted-foreground text-left">
        <th className="font-normal py-1.5">步骤</th>
        <th className="font-normal py-1.5">完成</th>
        <th className="font-normal py-1.5 text-right hidden sm:table-cell">跳过</th>
      </tr></thead>
      <tbody>{detail.steps.map(step => <tr key={step.name} className="border-t">
        <td className="py-1.5">{STEP_LABEL[step.name]}{step.viewed === null ? '' : <span className="text-[11px] text-muted-foreground ml-2">看到 {step.viewed}</span>}</td>
        <td className="py-1.5"><span className="flex items-center gap-2"><span className="h-2 rounded-full bg-[var(--chart-2)]" style={{ width: `${Math.max(2, ((step.viewed ?? step.completed) / max) * 100)}%`, maxWidth: '70%' }} /><span>{step.completed}</span></span></td>
        <td className="py-1.5 text-right hidden sm:table-cell">{step.skipped === null ? <span className="text-muted-foreground">— 快照只有完成数</span> : step.skipped}</td>
      </tr>)}</tbody>
    </table>
    <p className="text-[11px] text-muted-foreground mt-3">三步都完成 {detail.done}</p>
  </div>
}

function untilLine(metrics: UsersMetrics | undefined, snapshot: SnapshotView | undefined): string {
  const clock = metrics?.asOf ? `数据截至 ${melbourneStamp(metrics.asOf)}（墨尔本）` : '墨尔本时间'
  const shot = snapshot?.kind === 'ready' && snapshot.asOf ? (snapshot.asOf.includes('T') ? melbourneStamp(snapshot.asOf) : snapshot.asOf) : ''
  return shot ? `${clock} · 登录和引导截至 ${shot} 日快照` : clock
}

export function UsersTab({ from, to, revision = 0, onUnauthorized }: { from: string; to: string; revision?: number; onUnauthorized?: () => void }) {
  const shared = { revision, onUnauthorized }
  const metricsRes = useResource(usersMetricsUrl(from, to), { ...shared, validate: (value): value is UsersMetrics => parseMetrics(value) !== null })
  const usageRes = useResource(usageStatsUrl(from, to), { ...shared, validate: (value): value is Cohort => parseCohort(value, from, to) !== null })
  const snapshotRes = useResource(snapshotUrl(from, to), { ...shared, validate: (value): value is SnapshotView => parseSnapshot(value) !== null })
  const metrics = metricsRes.data ? metricsView(parseMetrics(metricsRes.data)!) : undefined
  const cohort = usageRes.data ? parseCohort(usageRes.data, from, to) ?? undefined : undefined
  const snapshot = snapshotRes.data ? parseSnapshot(snapshotRes.data) ?? undefined : undefined
  // The two snapshot cards fail together, so a bad snapshot is reported once; a 404 stays on each card as「还没有写入」.
  const snapshotFailure = snapshotRes.error && snapshotRes.error.status !== 404 ? snapshotRes.error : undefined
  const snapshotCardError = snapshotFailure ? undefined : snapshotRes.error
  return <div className="min-w-0" data-as-of={untilLine(metrics?.metrics, snapshot)}>
    <p className="text-xs text-muted-foreground mb-4">{untilLine(metrics?.metrics, snapshot)}</p>
    {snapshotFailure && <p role="alert" className="text-sm text-muted-foreground mb-4">{snapshotFailure.message}<button type="button" className="ml-2 underline" onClick={snapshotRes.retry}>重试</button></p>}
    <div className="grid gap-5">
      <AccountsCard view={metrics} loading={metricsRes.loading} error={metricsRes.error} onRetry={metricsRes.retry} />
      <CohortCard cohort={cohort} loading={usageRes.loading} error={usageRes.error} onRetry={usageRes.retry} />
      <div className="grid gap-5 lg:grid-cols-2">
        <LoginCard view={snapshot} loading={snapshotRes.loading} error={snapshotCardError} onRetry={snapshotRes.retry} />
        <OnboardingCard view={snapshot} loading={snapshotRes.loading} error={snapshotCardError} onRetry={snapshotRes.retry} />
      </div>
    </div>
  </div>
}
