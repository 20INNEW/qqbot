import type { ReactNode } from 'react'
import { useResource } from '../../use-resource.ts'
import { MetricCard } from '../MetricCard.tsx'
import { useSection } from '../use-section.ts'
import { deltaText, isQaWire, normalizeQa, toCsv, type MetricNumber, type MetricsEmpty, type QaMetrics } from '../metrics-client.ts'
import { PaceCharts } from './PaceCharts.tsx'
import {
  OUTCOME_LABEL, QA_SNAPSHOT_ISSUE, REASON_LABEL, TIER_LABEL,
  citedRate, countText, durationText, parseQaSnapshot, pointsText, presentQuestions, questionListCsv, ratioText, readQaDetail, snapshotAllZero,
  type QaDetail, type QaSnapshot, type QuestionRow,
} from './qa-metrics.ts'

const MISSING_SNAPSHOT: MetricsEmpty = { kind: 'source-missing', since: null, issue: QA_SNAPSHOT_ISSUE }
const ZERO: MetricsEmpty = { kind: 'zero', since: null, issue: null }

/**
 * Admin「问答」(#1093). D1 cards and the umami snapshot load apart, so a missing
 * snapshot does not hide the turn counts. CSV is the numbers already on the card.
 */
export function QaTab({ from, to, ready }: { from: string; to: string; ready: boolean }) {
  const metricsRes = useSection('qa', from, to, ready, isQaWire, normalizeQa)
  const snapshotUrl = ready ? `/api/admin/analytics-snapshot?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}` : null
  const snapshotRes = useResource<unknown>(snapshotUrl, { validate: (value): value is unknown => parseQaSnapshot(value) !== null })
  const body = metricsRes.data
  const detail = body ? readQaDetail(body) : null
  const rejected = !!body && !detail
  const parsed = snapshotRes.data ? parseQaSnapshot(snapshotRes.data) : null
  const snapshot = parsed && 'available' in parsed && parsed.available ? parsed : null
  const snapshotMissing = snapshotRes.error?.status === 404 || parsed?.available === false
  const snapEmpty: MetricsEmpty | null = snapshotMissing ? MISSING_SNAPSHOT : snapshot && snapshotAllZero(snapshot) ? ZERO : null
  const sectionEmpty = body?.empty ?? null
  const asOf = body?.asOf ?? null
  const snapAsOf = snapshot ? `${snapshot.asOf}T00:00:00.000Z` : null
  const metrics = body?.metrics ?? null
  // A bad snapshot fails every snapshot card the same way, so say it once for the page.
  const snapshotError = snapshotMissing ? null : snapshotRes.error?.message ?? null

  return <div className="min-w-0">
    {rejected && <p className="text-sm text-muted-foreground mb-4">问答计数里有不能显示的字段。</p>}
    {snapshotError && <p role="alert" className="text-sm text-muted-foreground mb-4">{snapshotError}<button type="button" className="ml-2 underline" onClick={snapshotRes.retry}>重试</button></p>}
    <div className="data-kpis">
      <CountCard title="提问" testId="questions" loading={metricsRes.loading} error={metricsRes.error?.message ?? null} onRetry={metricsRes.retry} empty={sectionEmpty} asOf={asOf} ready={ready} metric={metrics?.questions ?? null} mode="count" />
      <SuccessCard body={body} detail={detail} loading={metricsRes.loading} error={metricsRes.error?.message ?? null} onRetry={metricsRes.retry} ready={ready} />
      <DurationCard title="首字 P50" testId="first-token" loading={snapshotRes.loading && !snapshotMissing} error={null} onRetry={snapshotRes.retry} empty={snapEmpty} asOf={snapAsOf} ready={ready} value={snapshot?.firstTokenP50Ms ?? null} />
      <DurationCard title="完整回答 P50" testId="p50" loading={metricsRes.loading} error={metricsRes.error?.message ?? null} onRetry={metricsRes.retry} empty={sectionEmpty} asOf={asOf} ready={ready} metric={detail?.p50Ms ?? null} />
      <DurationCard title="完整回答 P95" testId="p95" loading={metricsRes.loading} error={metricsRes.error?.message ?? null} onRetry={metricsRes.retry} empty={sectionEmpty} asOf={asOf} ready={ready} metric={metrics?.p95Ms ?? null} />
      <RateCard title="带引用" testId="cited" loading={snapshotRes.loading && !snapshotMissing} error={null} onRetry={snapshotRes.retry} empty={snapEmpty} asOf={snapAsOf} ready={ready} value={snapshot ? citedRate(snapshot.cited) : null} />
      <CountCard title="赞" testId="up" loading={snapshotRes.loading && !snapshotMissing} error={null} onRetry={snapshotRes.retry} empty={snapEmpty} asOf={snapAsOf} ready={ready} metric={snapshot ? { value: snapshot.votes.up, previous: null } : null} mode="count" />
      <CountCard title="踩" testId="down" loading={snapshotRes.loading && !snapshotMissing} error={null} onRetry={snapshotRes.retry} empty={snapEmpty} asOf={snapAsOf} ready={ready} metric={snapshot ? { value: snapshot.votes.down, previous: null } : null} mode="count" />
    </div>
    <PaceCharts pace={body?.pace} alert={body?.paceAlert} loading={metricsRes.loading} error={metricsRes.error?.message ?? null} onRetry={metricsRes.retry} empty={sectionEmpty} asOf={asOf} ready={ready} />
    <div className="data-split">
      <QuestionCard title="热门问题" testId="top-questions" hint="已脱敏的提问，最多 10 条" loading={snapshotRes.loading && !snapshotMissing} error={null} onRetry={snapshotRes.retry} empty={snapEmpty} asOf={snapAsOf} ready={ready} rows={snapshot?.topQuestions ?? []} />
      <MissCard body={body} detail={detail} loading={metricsRes.loading} error={metricsRes.error?.message ?? null} onRetry={metricsRes.retry} ready={ready} snapshotMissing={snapshotMissing} snapshot={snapshot} snapLoading={snapshotRes.loading && !snapshotMissing} snapError={null} onSnapRetry={snapshotRes.retry} />
      <OutcomeCard detail={detail} loading={metricsRes.loading} error={metricsRes.error?.message ?? null} onRetry={metricsRes.retry} empty={sectionEmpty} asOf={asOf} ready={ready} />
      <TierCard detail={detail} loading={metricsRes.loading} error={metricsRes.error?.message ?? null} onRetry={metricsRes.retry} empty={sectionEmpty} asOf={asOf} ready={ready} />
      <ReasonCard snapshot={snapshot} empty={snapEmpty} asOf={snapAsOf} loading={snapshotRes.loading && !snapshotMissing} error={null} onRetry={snapshotRes.retry} ready={ready} />
    </div>
  </div>
}

function CountCard({ title, testId, loading, error, onRetry, empty, asOf, ready, metric, mode }: {
  title: string; testId: string; loading: boolean; error: string | null; onRetry: () => void; empty: MetricsEmpty | null; asOf: string | null; ready: boolean
  metric: MetricNumber | null; mode: 'count' | 'points'
}) {
  return <div data-metric={testId} className="min-w-0"><MetricCard title={title} asOf={asOf} loading={loading} error={error} onRetry={onRetry} empty={empty} csv={metric && !empty ? { filename: `${testId}.csv`, text: metricCsv(title, metric) } : null}>
    <Figure ready={ready}><p className="text-2xl sm:text-3xl font-semibold tabular-nums tracking-tight">{mode === 'points' ? pointsText(metric?.value) : countText(metric?.value)}</p>{metric?.previous != null && metric.value != null && <p className="text-[11px] text-muted-foreground mt-1">环比 {deltaText(metric, mode)}</p>}</Figure>
  </MetricCard></div>
}

function SuccessCard({ body, detail, loading, error, onRetry, ready }: {
  body?: QaMetrics; detail: QaDetail | null; loading: boolean; error: string | null; onRetry: () => void; ready: boolean
}) {
  const metric = body?.metrics?.successRate ?? null
  const limited = detail?.rateLimited?.value
  return <div data-metric="success" className="min-w-0"><MetricCard title="成功率" asOf={body?.asOf ?? null} loading={loading} error={error} onRetry={onRetry} empty={body?.empty ?? null} csv={metric && !body?.empty ? { filename: 'success.csv', text: metricCsv('成功率', metric) } : null}>
    <Figure ready={ready}>
      <p className="text-2xl sm:text-3xl font-semibold tabular-nums tracking-tight">{pointsText(metric?.value)}</p>
      {metric && <p className="text-[11px] text-muted-foreground mt-1">环比 {deltaText(metric, 'points')}</p>}
      <p className="text-xs text-muted-foreground mt-2">429 另计 {limited == null ? '—' : countText(limited)}，不算失败</p>
    </Figure>
  </MetricCard></div>
}

function DurationCard({ title, testId, loading, error, onRetry, empty, asOf, ready, value, metric }: {
  title: string; testId: string; loading: boolean; error: string | null; onRetry: () => void; empty: MetricsEmpty | null; asOf: string | null; ready: boolean
  value?: number | null; metric?: MetricNumber | null
}) {
  const shown = metric ? metric.value : value ?? null
  return <div data-metric={testId} className="min-w-0"><MetricCard title={title} asOf={asOf} loading={loading} error={error} onRetry={onRetry} empty={empty} csv={metric && !empty ? { filename: `${testId}.csv`, text: metricCsv(title, metric) } : null}>
    <Figure ready={ready}><p className="text-2xl sm:text-3xl font-semibold tabular-nums tracking-tight">{durationText(shown)}</p>{metric && <p className="text-[11px] text-muted-foreground mt-1">环比 {deltaText(metric, 'count')}</p>}</Figure>
  </MetricCard></div>
}

function RateCard({ title, testId, loading, error, onRetry, empty, asOf, ready, value }: {
  title: string; testId: string; loading: boolean; error: string | null; onRetry: () => void; empty: MetricsEmpty | null; asOf: string | null; ready: boolean; value: number | null
}) {
  return <div data-metric={testId} className="min-w-0"><MetricCard title={title} asOf={asOf} loading={loading} error={error} onRetry={onRetry} empty={empty} csv={null}>
    <Figure ready={ready}><p className="text-2xl sm:text-3xl font-semibold tabular-nums tracking-tight">{ratioText(value)}</p></Figure>
  </MetricCard></div>
}

function Figure({ ready, children }: { ready: boolean; children: ReactNode }) {
  if (!ready) return <p className="text-sm text-muted-foreground mt-5">先选择起止日期。</p>
  return <div className="mt-4 min-w-0">{children}</div>
}

function QuestionCard({ title, testId, hint, loading, error, onRetry, empty, asOf, ready, rows }: {
  title: string; testId: string; hint: string; loading: boolean; error: string | null; onRetry: () => void; empty: MetricsEmpty | null; asOf: string | null; ready: boolean; rows: QuestionRow[]
}) {
  const shown = presentQuestions(rows)
  return <div data-metric={testId} className="min-w-0"><MetricCard title={title} asOf={asOf} loading={loading} error={error} onRetry={onRetry} empty={empty} csv={!empty && ready ? { filename: `${testId}.csv`, text: questionListCsv(rows) } : null}>
    <Figure ready={ready}>
      <p className="text-xs text-muted-foreground mb-3">{hint}</p>
      <QuestionTable rows={shown.shown} hidden={shown.hidden} />
    </Figure>
  </MetricCard></div>
}

function QuestionTable({ rows, hidden }: { rows: QuestionRow[]; hidden: number }) {
  if (!rows.length && !hidden) return <p className="text-sm text-muted-foreground p-5 border rounded-xl">这个区间内是 0。</p>
  return <>
    {!!rows.length && <table className="data-table"><thead><tr><th>问题</th><th>次数</th></tr></thead><tbody>{rows.map((row, index) => <tr key={`${row.text}-${index}`}><td className="break-words">{row.text}</td><td>{row.count.toLocaleString('zh-CN')}</td></tr>)}</tbody></table>}
    {hidden > 0 && <p className="text-[11px] text-muted-foreground mt-3">另有 {hidden} 条含有联系方式，没有显示。</p>}
  </>
}

function MissCard({ body, detail, loading, error, onRetry, ready, snapshotMissing, snapshot, snapLoading, snapError, onSnapRetry }: {
  body?: QaMetrics; detail: QaDetail | null; loading: boolean; error: string | null; onRetry: () => void; ready: boolean
  snapshotMissing: boolean; snapshot: QaSnapshot | null; snapLoading: boolean; snapError: string | null; onSnapRetry: () => void
}) {
  const list = snapshot ? presentQuestions(snapshot.missedQuestions) : { shown: [], hidden: 0 }
  return <div data-metric="missed" className="min-w-0"><MetricCard title="未命中问题" asOf={body?.asOf ?? null} loading={loading} error={error} onRetry={onRetry} empty={body?.empty ?? null} csv={detail?.retrievedZero && !body?.empty ? { filename: 'missed.csv', text: questionListCsv(snapshot?.missedQuestions ?? []) } : null}>
    <Figure ready={ready}>
      <p className="text-xs text-muted-foreground mb-3">retrieved 为 0</p>
      <p className="text-2xl font-semibold tabular-nums">{countText(detail?.retrievedZero?.value)} <span className="text-sm font-normal text-muted-foreground">{pointsText(detail?.retrievedZeroRate?.value)}</span></p>
      {detail?.retrievedZero && <p className="text-[11px] text-muted-foreground mt-1 mb-4">环比 {deltaText(detail.retrievedZero, 'count')}</p>}
      {snapLoading ? <p className="text-xs text-muted-foreground">问题列表加载中…</p>
        : snapError ? <p className="text-sm text-muted-foreground">{snapError}<button type="button" className="ml-2 underline" onClick={onSnapRetry}>重试</button></p>
        : snapshotMissing ? <p className="text-sm text-muted-foreground p-5 border rounded-xl">数据源还没有写入（#{QA_SNAPSHOT_ISSUE}）。</p>
        : <QuestionTable rows={list.shown} hidden={list.hidden} />}
    </Figure>
  </MetricCard></div>
}

function OutcomeCard({ detail, loading, error, onRetry, empty, asOf, ready }: {
  detail: QaDetail | null; loading: boolean; error: string | null; onRetry: () => void; empty: MetricsEmpty | null; asOf: string | null; ready: boolean
}) {
  const parts = detail?.outcomes ? [
    ...OUTCOME_LABEL.map(([key, label]) => ({ label, value: detail.outcomes![key].value ?? 0 })),
    ...(detail.rateLimited?.value == null ? [] : [{ label: '429', value: detail.rateLimited.value }]),
  ] : []
  const total = parts.reduce((sum, part) => sum + part.value, 0) || 1
  return <div data-metric="outcomes" className="min-w-0"><MetricCard title="结果构成" asOf={asOf} loading={loading} error={error} onRetry={onRetry} empty={empty} csv={null}>
    <Figure ready={ready}><ul className="space-y-2">{parts.map(part => <li key={part.label} className="flex items-center gap-3 text-sm min-w-0">
      <span className="w-12 shrink-0 text-muted-foreground">{part.label}</span>
      <span className="h-2 rounded-full bg-[var(--chart-1)] min-w-0" style={{ width: `${Math.max(part.value ? 4 : 0, (part.value / total) * 100)}%`, maxWidth: '62%' }} />
      <span className="tabular-nums">{part.value.toLocaleString('zh-CN')}</span>
    </li>)}{!parts.length && <li className="text-sm text-muted-foreground">—</li>}</ul></Figure>
  </MetricCard></div>
}

function TierCard({ detail, loading, error, onRetry, empty, asOf, ready }: {
  detail: QaDetail | null; loading: boolean; error: string | null; onRetry: () => void; empty: MetricsEmpty | null; asOf: string | null; ready: boolean
}) {
  return <div data-metric="tiers" className="min-w-0"><MetricCard title="提问人" asOf={asOf} loading={loading} error={error} onRetry={onRetry} empty={empty} csv={null}>
    <Figure ready={ready}><div className="grid grid-cols-3 gap-3">{(['guest', 'email', 'member'] as const).map(tier => <div key={tier} className="min-w-0">
      <p className="text-xs text-muted-foreground">{TIER_LABEL[tier]}</p>
      <p className="text-2xl font-semibold tabular-nums mt-1">{countText(detail?.tiers?.[tier].value)}</p>
      {detail?.tiers && <p className="text-[11px] text-muted-foreground mt-1">环比 {deltaText(detail.tiers[tier], 'count')}</p>}
    </div>)}</div><p className="text-[11px] text-muted-foreground mt-3">只计人数档</p></Figure>
  </MetricCard></div>
}

function ReasonCard({ snapshot, empty, asOf, loading, error, onRetry, ready }: {
  snapshot: QaSnapshot | null; empty: MetricsEmpty | null; asOf: string | null; loading: boolean; error: string | null; onRetry: () => void; ready: boolean
}) {
  return <div data-metric="reasons" className="min-w-0"><MetricCard title="「没用」的原因" asOf={asOf} loading={loading} error={error} onRetry={onRetry} empty={empty} csv={null}>
    <Figure ready={ready}><ul className="space-y-2 text-sm">{REASON_LABEL.map(([key, label]) => <li key={key} className="flex justify-between gap-3 border-t py-1.5">
      <span className="text-muted-foreground">{label}</span><span className="tabular-nums">{snapshot ? snapshot.notUseful[key].toLocaleString('zh-CN') : '—'}</span>
    </li>)}</ul><p className="text-[11px] text-muted-foreground mt-3">点踩时选择的原因</p></Figure>
  </MetricCard></div>
}

function metricCsv(title: string, metric: MetricNumber): string {
  return metricCsvRows([[title, metric.value, metric.previous]])
}

function metricCsvRows(rows: (string | number | null)[][]): string {
  return toCsv(['指标', '本期', '上期'], rows)
}
