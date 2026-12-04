import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useResource } from '../use-resource'
import { KnowledgeGapPanel } from './KnowledgeGapPanel'
import { WeeklyPublishPanel } from './WeeklyPublishPanel'
import { IdeaWallPanel } from './IdeaWallPanel'
import { MetricCard } from './MetricCard'
import { metricsPath } from './metrics-client.ts'
import { contentViews, type CardSource, type ContentView } from './content-metrics.ts'

function sourceOf(loading: boolean, error: { status: number; message: string } | undefined, data: unknown): CardSource {
  if (data !== undefined) return { state: 'ready', body: data }
  if (error) return { state: 'error', status: error.status, message: error.message }
  if (loading) return { state: 'loading' }
  return { state: 'error', status: 0, message: '网络连接失败，请检查网络后重试' }
}

const SEARCH_TABS = [['zero', '零结果词'], ['gaps', '知识缺口']] as const

export function ContentTab({ from, to, ready }: { from: string; to: string; ready: boolean }) {
  const [searchTab, setSearchTab] = useState<'zero' | 'gaps'>('zero')
  const content = useResource<unknown>(ready ? metricsPath('content', from, to) : null)
  const ops = useResource<unknown>(ready ? metricsPath('ops', from, to) : null)
  const snapshot = useResource<unknown>(ready ? `/api/admin/analytics-snapshot?${new URLSearchParams({ from, to })}` : null)
  if (!ready) return <p className="text-sm text-muted-foreground">先选择起止日期。</p>
  const views = contentViews({
    content: sourceOf(content.loading, content.error, content.data),
    ops: sourceOf(ops.loading, ops.error, ops.data),
    snapshot: sourceOf(snapshot.loading, snapshot.error, snapshot.data),
  })
  const retry = (source: ContentView['retry']) => {
    if (source === 'content') content.retry()
    else if (source === 'ops') ops.retry()
    else if (source === 'snapshot') snapshot.retry()
  }
  return <div className="data-stack">{views.map(view => view.id === 'search'
    ? <div key={view.id} className="min-w-0 grid gap-3">
      <div className="data-tabs !mb-0" role="tablist" aria-label="站内搜索">
        {SEARCH_TABS.map(([id, text]) => <Button key={id} role="tab" aria-selected={searchTab === id} size="sm" variant={searchTab === id ? 'secondary' : 'ghost'} onClick={() => setSearchTab(id)}>{text}</Button>)}
      </div>
      {searchTab === 'zero' ? <ContentCard view={view} onRetry={() => retry(view.retry)} /> : <KnowledgeGapPanel />}
    </div>
    : <ContentCard key={view.id} view={view} onRetry={() => retry(view.retry)} />)}<WeeklyPublishPanel /><IdeaWallPanel /></div>
}

function cellClass(view: ContentView, index: number): string | undefined {
  const names = [
    index >= view.secondaryFrom ? 'data-col-secondary' : '',
    view.numberColumns.includes(index) ? 'data-num' : '',
  ].filter(Boolean)
  return names.length ? names.join(' ') : undefined
}

function ContentCard({ view, onRetry }: { view: ContentView; onRetry: () => void }) {
  const tone = view.loading ? 'loading' : view.error ? 'error' : view.empty ? view.empty.kind : view.zero ? 'zero' : 'ready'
  return <div data-card={view.id} data-tone={tone}>
    <MetricCard title={view.title} asOf={view.asOf} loading={view.loading} error={view.error} onRetry={onRetry} empty={view.empty} csv={view.csv}>
      {view.note && <p className="text-xs text-muted-foreground mt-2">{view.note}</p>}
      {view.zero && <p className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">{view.zero}</p>}
      {!!view.kpis.length && <div className="data-kpis">{view.kpis.map(item => <div key={item.label} className="min-w-0">
        <p className="mb-2 text-xs text-muted-foreground">{item.label}</p>
        <p className="text-3xl font-semibold tabular-nums">{item.value}</p>
        {item.hint && <p className="mt-1 text-[11px] leading-5 text-muted-foreground">{item.hint}</p>}
      </div>)}</div>}
      {!!view.headers.length && <div className="mt-5 min-w-0"><table className="data-table">
        <thead><tr>{view.headers.map((header, index) => <th key={header} className={index >= view.secondaryFrom ? 'data-col-secondary' : undefined}>{header}</th>)}</tr></thead>
        <tbody>{view.rows.map((row, index) => <tr key={index}>{row.map((value, cell) => <td key={cell} className={cellClass(view, cell)}>{value}</td>)}</tr>)}</tbody>
      </table></div>}
    </MetricCard>
  </div>
}
