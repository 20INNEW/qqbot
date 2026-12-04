import { MetricCard } from '../MetricCard.tsx'
import { toCsv, type MetricsEmpty, type PaceAlert, type PaceDay } from '../metrics-client.ts'
import { durationText } from './qa-metrics.ts'

/** Most days drawn; a longer range shows the latest ones, the CSV keeps all. */
export const PACE_MAX_ROWS = 31

const dayLabel = (day: string) => day.slice(5)
const oneDecimal = (value: number | null) => (value == null ? '—' : String(Math.round(value * 10) / 10))

type Series = { id: string; title: string; hint: string; pick: (d: PaceDay) => number | null; text: (d: PaceDay) => string; csvHeaders: string[]; csv: (d: PaceDay) => (string | number | null)[] }

export const PACE_SERIES: Series[] = [
  {
    id: 'pace-time', title: '回答耗时（中位 / 90%）', hint: '条长是 90% 耗时，只算成功回答；一天一条。',
    pick: d => d.p90Ms, text: d => `${durationText(d.p50Ms)} / ${durationText(d.p90Ms)}${d.over30s ? `，${d.over30s} 轮超 30 秒` : ''}`,
    csvHeaders: ['日期', '成功回答', '中位毫秒', '90% 毫秒', '超过 30 秒'], csv: d => [d.day, d.turns, d.p50Ms, d.p90Ms, d.over30s],
  },
  {
    id: 'pace-tools', title: '平均工具调用', hint: '每轮平均调用工具的次数；上限 4 次。',
    pick: d => d.avgToolCalls, text: d => oneDecimal(d.avgToolCalls),
    csvHeaders: ['日期', '成功回答', '平均工具调用'], csv: d => [d.day, d.turns, d.avgToolCalls],
  },
  {
    id: 'pace-output', title: '平均输出长度', hint: '每轮平均输出 token；目标 1200 以内。',
    pick: d => d.avgOutputTokens, text: d => (d.avgOutputTokens == null ? '—' : `${Math.round(d.avgOutputTokens).toLocaleString('zh-CN')} token`),
    csvHeaders: ['日期', '成功回答', '平均输出 token'], csv: d => [d.day, d.turns, d.avgOutputTokens],
  },
]

function Bars({ series, days }: { series: Series; days: PaceDay[] }) {
  const shown = days.slice(-PACE_MAX_ROWS)
  const max = Math.max(0, ...shown.map(d => series.pick(d) ?? 0))
  return <ul className="space-y-1.5 mt-3" data-testid={`${series.id}-rows`}>
    {shown.map(d => {
      const value = series.pick(d)
      return <li key={d.day} className="flex items-center gap-2 text-xs min-w-0">
        <span className="w-11 shrink-0 text-muted-foreground tabular-nums">{dayLabel(d.day)}</span>
        <span className="h-2 rounded-full bg-[var(--chart-1)] shrink-0" style={{ width: `${value && max ? Math.max(3, (value / max) * 42) : 0}%` }} />
        <span className="tabular-nums min-w-0 break-words">{value == null ? '—' : series.text(d)}</span>
      </li>
    })}
  </ul>
}

/** 「问答」tab, #1332: three small per-day charts and the note when the 90th percentile stays high. */
export function PaceCharts({ pace, alert, loading, error, onRetry, empty, asOf, ready }: {
  pace: PaceDay[] | undefined; alert: PaceAlert | undefined; loading: boolean; error: string | null; onRetry: () => void; empty: MetricsEmpty | null; asOf: string | null; ready: boolean
}) {
  const days = pace ?? []
  const none = days.every(d => d.turns === 0)
  return <>
    {alert?.fired && <p role="status" data-testid="pace-alert" className="text-sm mb-4">
      网页问夹夹 90% 耗时连续 {alert.days} 天超过 {Math.round(alert.thresholdMs / 1000)} 秒{alert.lastDay ? `（最近一次到 ${alert.lastDay}）` : ''}。
    </p>}
    <div className="data-split" data-metric="pace">
      {PACE_SERIES.map(series => <div key={series.id} data-metric={series.id} className="min-w-0">
        <MetricCard title={series.title} asOf={asOf} loading={loading} error={error} onRetry={onRetry} empty={empty}
          csv={ready && pace && !empty ? { filename: `${series.id}.csv`, text: toCsv(series.csvHeaders, days.map(series.csv)) } : null}>
          {!ready ? <p className="text-sm text-muted-foreground mt-5">先选择起止日期。</p>
            : pace === undefined ? <p className="text-sm text-muted-foreground mt-5">这个环境的数据接口还没有按天的耗时。</p>
            : none ? <p className="text-sm text-muted-foreground mt-5">这个区间内没有成功回答。</p>
            : <><p className="text-xs text-muted-foreground mt-3">{series.hint}</p><Bars series={series} days={days} /></>}
        </MetricCard>
      </div>)}
    </div>
  </>
}
