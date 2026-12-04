import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { DateRangePicker } from '@/components/site/DateRangePicker'
import { ContentTab } from './ContentTab'
import { GroupTab } from './GroupTab'
import { HealthTab } from './HealthTab'
import { MetricCard } from './MetricCard'
import { ModelCostTab } from './ModelCostTab'
import { QaTab } from './metrics/QaTab.tsx'
import { TrafficTab } from './TrafficTab'
import { UsersTab } from './users/UsersTab'
import { useSection } from './use-section'
import { formatMelbourne } from './melbourne-time'
import {
  DATA_TABS, RANGE_OPTIONS, attentionItems, attentionNoData, comparisonCell, deltaText, downloadCsv, isGroupWire, isOpsWire, isQaWire, isUsersWire, normalizeGroup, normalizeOps, normalizeQa, normalizeUsers,
  readSelection, selectionBounds, toCsv, writeSelection,
  type DataSelection, type MetricNumber, type QaMetrics,
} from './metrics-client'

type View<T> = { data?: T; error?: { message: string }; loading: boolean; retry: () => void }

function useQa(from: string, to: string, ready: boolean) {
  return useSection('qa', from, to, ready, isQaWire, normalizeQa)
}
function useUsers(from: string, to: string, ready: boolean) {
  return useSection('users', from, to, ready, isUsersWire, normalizeUsers)
}
function useGroup(from: string, to: string, ready: boolean) {
  return useSection('group', from, to, ready, isGroupWire, normalizeGroup)
}
function useOps(from: string, to: string, ready: boolean) {
  return useSection('ops', from, to, ready, isOpsWire, normalizeOps)
}

function countText(metric: MetricNumber): string {
  return metric.value == null ? '—' : metric.value.toLocaleString('zh-CN')
}

function Kpi({ title, view, metric, mode, from, to, ready }: {
  title: string
  view: View<{ asOf: string; empty: QaMetrics['empty']; metrics: unknown }>
  metric: MetricNumber | null
  mode: 'count' | 'points'
  from: string
  to: string
  ready: boolean
}) {
  const body = view.data
  const csv = body && metric && !body.empty ? {
    filename: `${title}-${from}-${to}.csv`,
    text: toCsv(['指标', '本期', '上期', '区间起', '区间止', '数据截至'], [[title, metric.value, metric.previous, from, to, body.asOf]]),
  } : null
  return (
    <MetricCard title={title} asOf={body?.asOf ?? null} loading={view.loading} error={null} onRetry={view.retry} empty={body?.empty ?? null} csv={csv}>
      {!ready ? <p className="text-sm text-muted-foreground mt-5">先选择起止日期。</p> : !metric ? <p className="text-3xl font-semibold tracking-tight tabular-nums mt-4">—</p> : <>
        <p className="text-3xl font-semibold tracking-tight tabular-nums mt-4">{mode === 'points' ? (metric.value == null ? '—' : `${metric.value}%`) : countText(metric)}</p>
        <p className="text-xs text-muted-foreground mt-2">环比 {deltaText(metric, mode)}</p>
      </>}
    </MetricCard>
  )
}

function Overview({ from, to, ready }: { from: string; to: string; ready: boolean }) {
  const qa = useQa(from, to, ready)
  const users = useUsers(from, to, ready)
  const group = useGroup(from, to, ready)
  const ops = useOps(from, to, ready)
  const qaBody = qa.data?.metrics
  const userBody = users.data?.metrics
  const groupBody = group.data?.metrics
  const opsBody = ops.data?.metrics
  const attention = {
    successRate: qa.data?.empty ? null : qaBody?.successRate,
    p95Ms: qa.data?.empty ? null : qaBody?.p95Ms,
    paceAlert: qa.data?.empty ? null : qa.data?.paceAlert,
    reportWindow: ops.data?.empty ? null : opsBody?.reportWindow,
    crawler5xx: ops.data?.empty ? null : opsBody?.crawler5xx.value,
    feedbackBacklog: ops.data?.empty ? null : opsBody?.feedbackBacklog.value,
  }
  const notes = attentionItems(attention)
  const noData = attentionNoData(attention)
  const rows: { title: string; metric: MetricNumber | null; mode: 'count' | 'points'; view: View<{ empty: QaMetrics['empty'] }> }[] = [
    { title: '提问', metric: qaBody?.questions ?? null, mode: 'count', view: qa },
    { title: '成功率', metric: qaBody?.successRate ?? null, mode: 'points', view: qa },
    { title: '活跃账号', metric: userBody?.activeAccounts ?? null, mode: 'count', view: users },
    { title: '群聊回答', metric: groupBody?.answers ?? null, mode: 'count', view: group },
  ]
  const tableCsv = {
    filename: `区间对比-${from}-${to}.csv`,
    text: toCsv(['指标', '本期', '上期', '环比'], rows.map(row => [
      row.title,
      row.metric?.value ?? null,
      row.metric?.previous ?? null,
      row.metric ? deltaText(row.metric, row.mode) : null,
    ])),
  }
  const waiting = !ready
  // Sections that fail the same way (a bad body or a down Worker) are said once for the page, not once per card.
  const failed = ready ? [qa, users, group, ops].filter(view => view.error) : []
  const failureMessages = [...new Set(failed.map(view => view.error!.message))]
  return (
    <>
      {failed.length > 0 && <p role="alert" className="text-sm text-muted-foreground mb-4">{failureMessages.join(' ')}<Button variant="link" size="sm" className="h-auto p-0 ml-2 text-xs" onClick={() => failed.forEach(view => view.retry())}>重试</Button></p>}
      <div className="data-kpis">
        <Kpi title="提问" view={qa} metric={qaBody?.questions ?? null} mode="count" from={from} to={to} ready={ready} />
        <Kpi title="成功率" view={qa} metric={qaBody?.successRate ?? null} mode="points" from={from} to={to} ready={ready} />
        <Kpi title="活跃账号" view={users} metric={userBody?.activeAccounts ?? null} mode="count" from={from} to={to} ready={ready} />
        <Kpi title="群聊回答" view={group} metric={groupBody?.answers ?? null} mode="count" from={from} to={to} ready={ready} />
      </div>
      <div className="data-stack">
        <Card>
          <CardContent className="p-6">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h2 className="font-semibold">需要注意</h2>
              {!waiting && <Button variant="outline" size="sm" aria-label="导出需要注意" onClick={() => downloadCsv(`需要注意-${from}-${to}.csv`, toCsv(['规则', '说明'], [...notes, ...noData].length ? [...notes, ...noData].map(item => [item.id, item.text]) : [['无', '这个区间没有触发这些规则。']]))}>导出</Button>}
            </div>
            <p className="text-xs text-muted-foreground mt-2">规则是写死的：成功率下降超过 5 个百分点、P95 涨 50% 或更多、报告窗口异常、爬虫 5xx、反馈积压。</p>
            {waiting ? <p className="text-sm text-muted-foreground mt-5">先选择起止日期。</p> : <>
              {qa.loading && <p className="text-xs text-muted-foreground mt-4">问答指标加载中…</p>}
              {(qa.error || ops.error) && <p className="text-sm text-muted-foreground mt-4">有指标没有加载，暂时无法判断。</p>}
              {ops.loading && <p className="text-xs text-muted-foreground mt-4">运行指标加载中…</p>}
              {notes.length > 0 && <ul className="mt-4 space-y-2 text-sm">{notes.map(item => <li key={item.id} className="border rounded-xl px-4 py-3">{item.text}</li>)}</ul>}
              {(!qa.loading && !ops.loading && !qa.error && !ops.error) && <>
                {noData.length > 0 && <ul aria-label="暂无数据的规则" className="mt-4 space-y-2 text-sm text-muted-foreground">{noData.map(item => <li key={item.id} className="border rounded-xl px-4 py-3">{item.text}</li>)}</ul>}
                {!notes.length && !noData.length && <p className="text-sm text-muted-foreground mt-5">这个区间没有触发这些规则。</p>}
              </>}
            </>}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-6">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h2 className="font-semibold">区间对比</h2>
              <Button variant="outline" size="sm" aria-label="导出区间对比" onClick={() => downloadCsv(tableCsv.filename, tableCsv.text)}>导出</Button>
            </div>
            <p className="text-xs text-muted-foreground mt-2">上期是上一个等长区间。窄屏不显示上期这一列。</p>
            <div className="mt-4">
              <table className="data-table">
                <thead><tr><th>指标</th><th>本期</th><th className="data-col-secondary">上期</th><th>环比</th></tr></thead>
                <tbody>
                  {rows.map(row => (
                    <tr key={row.title}>
                      <td>{row.title}</td>
                      <td className="data-num">{row.view.loading ? '加载中' : row.view.data?.empty ? emptyShort(row.view.data.empty.kind) : row.metric ? comparisonCell(row.metric.value, row.mode, 'current') : '—'}</td>
                      <td className="data-col-secondary data-num">{row.metric ? comparisonCell(row.metric.previous, row.mode, 'previous') : '—'}</td>
                      <td className="data-num">{row.metric ? deltaText(row.metric, row.mode) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
        <Placeholder title="访客" />
        <Placeholder title="打开或回答" />
        <Placeholder title="访问到回访" />
      </div>
    </>
  )
}

function emptyShort(kind: 'zero' | 'before-recording' | 'source-missing'): string {
  if (kind === 'zero') return '区间内为 0'
  if (kind === 'before-recording') return '上线前无记录'
  return '数据源未写入'
}

function Placeholder({ title }: { title: string }) {
  return (
    <Card>
      <CardContent className="p-6">
        <h2 className="font-semibold">{title}</h2>
        <p className="text-xs text-muted-foreground mt-2">占位 · 网站行为数据等快照接入后再显示</p>
      </CardContent>
    </Card>
  )
}

function LaterTab({ label }: { label: string }) {
  return (
    <Card>
      <CardContent className="p-6">
        <h2 className="font-semibold">{label}</h2>
        <p className="text-sm text-muted-foreground mt-2">这个标签的卡片随后接上。时间范围已经记在地址里。</p>
      </CardContent>
    </Card>
  )
}

/** Admin 「数据」: eight tabs and the time range live in the URL (#1091). */
export function DataPage({ now }: { now?: Date }) {
  const [clock, setClock] = useState(() => now ?? new Date())
  const [selection, setSelection] = useState<DataSelection>(() => readSelection(window.location.search))
  useEffect(() => {
    if (now) return
    const id = setInterval(() => setClock(new Date()), 60_000)
    return () => clearInterval(id)
  }, [now])
  useEffect(() => {
    const next = writeSelection(window.location.search, selection)
    if (window.location.search !== next) window.history.replaceState(null, '', `${window.location.pathname}${next}`)
  }, [selection])
  useEffect(() => {
    const onPop = () => setSelection(readSelection(window.location.search))
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  const bounds = selectionBounds(selection, clock)
  const tabLabel = DATA_TABS.find(([id]) => id === selection.tab)?.[1] ?? '概览'
  return (
    <div className="data-page">
      <section className="page-intro">
        <div className="eyebrow"><span className="short-rule" />DATA</div>
        <h1>数据</h1>
        <p><span className="whitespace-nowrap">墨尔本时间</span> {formatMelbourne(clock)}。每张卡单独加载，并标出数据截至的时间。</p>
      </section>
      <div className="data-ranges" role="group" aria-label="时间范围">
        {RANGE_OPTIONS.map(([key, label]) => (
          <Button key={key} size="sm" variant={selection.range === key ? 'secondary' : 'ghost'} aria-pressed={selection.range === key} onClick={() => setSelection(prev => ({ ...prev, range: key, ...(key === 'custom' ? {} : { from: '', to: '' }) }))}>{label}</Button>
        ))}
        {selection.range === 'custom' && (
          <DateRangePicker from={selection.from} to={selection.to} calendar="melbourne" className="h-9! w-40" onChange={(from, to) => setSelection(prev => ({ ...prev, range: 'custom', from, to }))} />
        )}
      </div>
      <div className="data-tabs" role="tablist" aria-label="数据标签">
        {DATA_TABS.map(([id, label]) => (
          <Button key={id} role="tab" aria-selected={selection.tab === id} size="sm" variant={selection.tab === id ? 'secondary' : 'ghost'} onClick={() => setSelection(prev => ({ ...prev, tab: id }))}>{label}</Button>
        ))}
      </div>
      {selection.tab === 'overview'
        ? <Overview from={bounds.from} to={bounds.to} ready={bounds.ready} />
        : selection.tab === 'qa'
          ? <QaTab from={bounds.from} to={bounds.to} ready={bounds.ready} />
          : selection.tab === 'users'
            ? (bounds.ready ? <UsersTab from={bounds.from} to={bounds.to} /> : <p className="text-sm text-muted-foreground mt-5">先选择起止日期。</p>)
            : selection.tab === 'content'
              ? <ContentTab from={bounds.from} to={bounds.to} ready={bounds.ready} />
              : selection.tab === 'group'
                ? <GroupTab from={bounds.from} to={bounds.to} ready={bounds.ready} />
                : selection.tab === 'traffic'
                  ? <TrafficTab from={bounds.from} to={bounds.to} ready={bounds.ready} />
                  : selection.tab === 'model'
                    ? <ModelCostTab from={bounds.from} to={bounds.to} ready={bounds.ready} />
                    : selection.tab === 'health'
                      ? <HealthTab from={bounds.from} to={bounds.to} ready={bounds.ready} />
                      : <LaterTab label={tabLabel} />}
    </div>
  )
}
