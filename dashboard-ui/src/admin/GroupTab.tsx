import { useMemo } from 'react'
import { MetricCard } from './MetricCard'
import { useResource } from '../use-resource'
import { deltaText, emptyCopy, metricsPath } from './metrics-client'
import {
  ACTIVITY_TITLES, activityCsv, activityEmpty, alertsCsv, answersCsv, cardEmpty, failureLabel, formatMs, isActivityStats,
  parseActivity, previousWindow, refusalsCsv, share, SOURCE_MISSING, STATUS_LABEL, STATUSES, unwrittenCsv,
  type ActivityStats, type ActivityTitle, type GroupTabMetrics,
} from './group-metrics.ts'
import { isGroupWire, isHealthWire, normalizeGroupTab, type GroupWire, type HealthWire } from './wire.ts'

const NOTE: Record<ActivityTitle, string> = {
  消息量: '按天汇总相加，不显示群和发言人。',
  参与群友: '区间内发过言的人数，只计人数。',
  热门话题: '区间内出现三次以上的话题，只显示话题和条数。',
}

function Activity({ title, from, to, stats, loading, error, onRetry }: {
  title: ActivityTitle
  from: string
  to: string
  stats: ActivityStats | null
  loading: boolean
  error: string | null
  onRetry: () => void
}) {
  const filename = from && to ? `${title}-${from}-${to}.csv` : `${title}.csv`
  const empty = stats ? activityEmpty(stats) : null
  const csv = { filename, text: stats ? activityCsv(title, stats) : unwrittenCsv(title) }
  return (
    <MetricCard title={title} asOf={stats?.asOf ?? null} loading={loading} error={error} onRetry={onRetry} empty={null} csv={csv}>
      {!stats ? <p className="text-sm text-muted-foreground mt-5">先选择起止日期。</p>
        : empty || stats.state !== 'data' ? <p className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">{emptyCopy(empty ?? SOURCE_MISSING)}</p>
        : <ActivityBody title={title} stats={stats} />}
    </MetricCard>
  )
}

function ActivityBody({ title, stats }: { title: ActivityTitle; stats: Extract<ActivityStats, { state: 'data' }> }) {
  return <>
    {title === '消息量' && <>
      <p className="text-3xl font-semibold tracking-tight tabular-nums mt-4">{(stats.user + stats.bot).toLocaleString('zh-CN')}</p>
      <p className="text-xs text-muted-foreground mt-2">群友 {stats.user.toLocaleString('zh-CN')} · 机器人 {stats.bot.toLocaleString('zh-CN')}</p>
    </>}
    {title === '参与群友' && <p className="text-3xl font-semibold tracking-tight tabular-nums mt-4">{stats.speakers.toLocaleString('zh-CN')}</p>}
    {title === '热门话题' && (stats.topics.length === 0
      ? <p className="text-sm text-muted-foreground mt-4">这个区间内没有出现三次以上的话题。</p>
      : <ul className="mt-4 text-sm text-muted-foreground">{stats.topics.map(topic => <li key={topic.sample} className="flex justify-between gap-3 border-t py-1.5"><span className="break-words min-w-0">{topic.sample}</span><span className="tabular-nums text-foreground">{topic.count}</span></li>)}</ul>)}
    <p className="text-[11px] text-muted-foreground mt-3">{NOTE[title]}{stats.latestDay ? `最近一天 ${stats.latestDay}。` : ''}</p>
  </>
}

function Activities({ from, to, ready }: { from: string; to: string; ready: boolean }) {
  const res = useResource<ActivityStats>(ready ? statsPath(from, to) : null, { validate: isActivityStats })
  const stats = res.data ? parseActivity(res.data) : null
  const error = ready && !res.loading && (res.error || !stats) ? (res.error?.message ?? '服务返回了无法识别的数据，请稍后重试') : null
  return (
    <div className="data-stack">
      {ACTIVITY_TITLES.map(title => <Activity key={title} title={title} from={from} to={to} stats={stats} loading={ready && res.loading} error={error} onRetry={res.retry} />)}
    </div>
  )
}

const statsPath = (from: string, to: string) => `/api/stats?${new URLSearchParams({ from, to })}`

function Count({ data, value, previous, note, extra }: {
  data: GroupTabMetrics
  value: number
  previous: number | null
  note: string
  extra?: string
}) {
  return <>
    <p className="text-3xl font-semibold tracking-tight tabular-nums mt-4">{value.toLocaleString('zh-CN')}</p>
    <p className="text-xs text-muted-foreground mt-2">环比 {deltaText({ value, previous }, 'count')}（{previousWindow(data)}）</p>
    <p className="text-[11px] text-muted-foreground mt-3">{note}</p>
    {extra && <p className="text-xs text-muted-foreground mt-4">{extra}</p>}
  </>
}

function Answers({ data }: { data: GroupTabMetrics }) {
  const answers = data.metrics?.answers
  const empty = answers ? cardEmpty(data.empty, answers.value) : data.empty
  const csv = { filename: `群聊回答量-${data.from}-${data.to}.csv`, text: answersCsv(data) }
  return (
    <MetricCard title="群聊回答量" asOf={data.asOf} loading={false} error={null} onRetry={() => {}} empty={null} csv={csv}>
      {empty ? <p className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">{emptyCopy(empty)}</p> : answers && (
        <Count data={data} value={answers.value} previous={answers.previous} note="每轮一条，只计次数。" extra={`耗时 P50 ${formatMs(answers.p50ms)} · P95 ${formatMs(answers.p95ms)} · 备用回答 ${answers.fallback} · 工具调用 ${answers.toolCalls}`} />
      )}
    </MetricCard>
  )
}

function StatusTable({ data }: { data: GroupTabMetrics }) {
  const answers = data.metrics?.answers
  if (!answers || cardEmpty(data.empty, answers.value)) return null
  return (
    <div className="data-stack">
      <MetricCard title="回答状态" asOf={data.asOf} loading={false} error={null} onRetry={() => {}} empty={null} csv={null}>
        <div className="data-table-scroll mt-4">
          <table className="data-table">
            <thead><tr><th>状态</th><th>次数</th><th>占比</th></tr></thead>
            <tbody>
              {STATUSES.map(status => (
                <tr key={status}>
                  <td>{STATUS_LABEL[status]}</td>
                  <td className="data-num">{answers.byStatus[status]}</td>
                  <td className="data-num">{share(answers.byStatus[status], answers.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {answers.byFailure.length > 0 && (
          <ul className="mt-4 text-sm text-muted-foreground">
            {answers.byFailure.map(row => <li key={row.code} className="flex justify-between gap-3 border-t py-1.5"><span>{failureLabel(row.code)}</span><span className="tabular-nums text-foreground">{row.count}</span></li>)}
          </ul>
        )}
      </MetricCard>
    </div>
  )
}

function Refusals({ data }: { data: GroupTabMetrics }) {
  const refusals = data.metrics?.refusals
  const empty = refusals ? cardEmpty(data.empty, refusals.value) : data.empty
  const csv = { filename: `拒答次数-${data.from}-${data.to}.csv`, text: refusalsCsv(data) }
  return (
    <MetricCard title="拒答次数" asOf={data.asOf} loading={false} error={null} onRetry={() => {}} empty={null} csv={csv}>
      {empty ? <p className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">{emptyCopy(empty)}</p> : refusals && (
        <Count data={data} value={refusals.value} previous={refusals.previous} note="不予回答，按提问消息去重，只计次数。" />
      )}
    </MetricCard>
  )
}

function Alerts({ data, loading, error, onRetry }: { data: GroupTabMetrics; loading: boolean; error: string | null; onRetry: () => void }) {
  const alerts = data.metrics?.alerts
  const total = alerts ? alerts.ingestAlerting + alerts.ingestFailures + alerts.mentionOpen : 0
  const empty = alerts ? cardEmpty(data.empty, total) : data.empty
  const csv = { filename: `接入失败告警-${data.from}-${data.to}.csv`, text: alertsCsv(data) }
  const extra = alerts && !empty ? `连续失败累计 ${alerts.ingestFailures} · 未收尾的提及 ${alerts.mentionOpen}` : undefined
  return (
    <MetricCard title="接入失败告警" asOf={data.asOf} loading={loading} error={alerts ? null : error} onRetry={onRetry} empty={null} csv={alerts ? csv : null}>
      {empty || !alerts ? <p className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">{empty ? emptyCopy(empty) : ''}</p> : (
        <Count data={data} value={alerts.ingestAlerting} previous={alerts.previous} note="只计正在告警的群数，不显示群，是当前快照。" extra={extra} />
      )}
    </MetricCard>
  )
}

function Slot({ title, asOf, loading, error, onRetry }: {
  title: string
  asOf: string | null
  loading: boolean
  error: string | null
  onRetry: () => void
}) {
  return <MetricCard title={title} asOf={asOf} loading={loading} error={error} onRetry={onRetry} empty={null} csv={null} />
}

/** Group tab (#1096). Activity cards read session_daily_stats_by_group through /api/stats (#1123, #1275); only a range with no summary row shows the empty state. */
export function GroupTab({ from, to, ready }: { from: string; to: string; ready: boolean }) {
  const res = useResource<GroupWire>(ready ? metricsPath('group', from, to) : null, { validate: isGroupWire })
  const health = useResource<HealthWire>(ready ? metricsPath('health', from, to) : null, { validate: isHealthWire })
  const data = useMemo(() => res.data ? normalizeGroupTab(res.data, health.data?.alerts ?? null) : null, [res.data, health.data])
  const alertsError = health.error?.message ?? '没有读到接入失败告警。'
  const failed = ready && !res.loading && (res.error || !data)
  return (
    <div data-group-tab>
      {!ready ? (
        <div className="data-kpis cols-3">
          {['群聊回答量', '拒答次数', '接入失败告警'].map(title => (
            <MetricCard key={title} title={title} asOf={null} loading={false} error={null} onRetry={() => {}} empty={null} csv={null}>
              <p className="text-sm text-muted-foreground mt-5">先选择起止日期。</p>
            </MetricCard>
          ))}
        </div>
      ) : res.loading ? (
        <div className="data-kpis cols-3" data-loading>
          {['群聊回答量', '拒答次数', '接入失败告警'].map(title => <Slot key={title} title={title} asOf={null} loading error={null} onRetry={res.retry} />)}
        </div>
      ) : failed ? (
        <div className="data-kpis cols-3">
          {['群聊回答量', '拒答次数', '接入失败告警'].map(title => (
            <Slot key={title} title={title} asOf={null} loading={false} error={res.error?.message ?? '服务返回了无法识别的数据，请稍后重试'} onRetry={res.retry} />
          ))}
        </div>
      ) : data && (
        <>
          <div className="data-kpis cols-3"><Answers data={data} /><Refusals data={data} /><Alerts data={data} loading={health.loading} error={alertsError} onRetry={health.retry} /></div>
          <StatusTable data={data} />
        </>
      )}
      <Activities from={from} to={to} ready={ready} />
    </div>
  )
}
