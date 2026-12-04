import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api, toApiError } from '../api'
import { useResource } from '../use-resource'
import { MetricCard } from './MetricCard'
import {
  GAP_CHANNEL, GAP_KIND, GAP_STATUS, GAP_SUGGESTION, NO_FILTER, gapCsv, gapKpis, gapPath, isGapReport, kindLabel, maskGapReport, reappearLabel,
  type GapFilter, type GapItem, type GapReport, type GapStatus, type GapSuggestion,
} from './gap-metrics'

const ALL = 'all'

function FilterSelect({ name, value, options, onChange, wide = false }: { name: string; value: string; options: readonly (readonly [string, string])[]; onChange: (value: string) => void; wide?: boolean }) {
  return <Select value={value || ALL} onValueChange={next => onChange(next === ALL ? '' : next)}>
    <SelectTrigger size="sm" className={`min-w-0 w-full ${wide ? 'sm:w-52' : 'sm:w-36'}`} aria-label={name}><SelectValue /></SelectTrigger>
    <SelectContent>
      <SelectItem value={ALL}>{name}：全部</SelectItem>
      {options.map(([id, text]) => <SelectItem key={id} value={id}>{name}：{text}</SelectItem>)}
    </SelectContent>
  </Select>
}

/** Admin 数据页 → 内容与知识库 → 站内搜索 → 知识缺口 (#1202). Existing MetricCard, table and Select only. */
export function KnowledgeGapPanel() {
  const [filter, setFilter] = useState<GapFilter>(NO_FILTER)
  const [saving, setSaving] = useState<number | null>(null)
  const view = useResource<GapReport>(gapPath(filter), { validate: isGapReport, keep: true })
  const report = useMemo(() => view.data ? maskGapReport(view.data) : null, [view.data])

  const save = async (item: GapItem, change: { status?: GapStatus; suggestion?: GapSuggestion }) => {
    if (!report?.week) return
    setSaving(item.id)
    try {
      await api('/api/admin/knowledge-gaps', { week: report.week, id: item.id, ...change }, undefined, false, { validate: isGapReport })
      view.retry()
    } catch (e) {
      toast.error(`没保存：${toApiError(e).message}`)
    } finally { setSaving(null) }
  }

  const empty = !!report && report.metrics.total === 0
  return <div data-card="gaps" data-tone={view.loading ? 'loading' : view.error ? 'error' : empty ? 'zero' : 'ready'}>
    <MetricCard title="知识缺口" asOf={report?.asOf ?? null} loading={view.loading && !report} error={view.error?.message ?? null} onRetry={view.retry} empty={null} csv={report ? gapCsv(report) : null}>
      <p className="text-xs text-muted-foreground mt-2">每周前 20 个没答上、只答上一部分或搜不到的话题；只显示话题和脱敏后的样例问法，不显示原话、号码和昵称。</p>
      {report && empty && <p className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">暂无信号（可能未接入）。没有信号不代表没有缺口；每周汇总上一周之后，话题会出现在这里。</p>}
      {report && !empty && <>
        <div className="data-kpis mt-5">{gapKpis(report).map(item => <div key={item.label} className="min-w-0">
          <p className="mb-2 text-xs text-muted-foreground">{item.label}</p>
          <p className="text-3xl font-semibold tabular-nums">{item.value}</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">{item.hint}</p>
        </div>)}</div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="筛选">
          <FilterSelect name="类型" value={filter.kind} options={GAP_KIND} onChange={kind => setFilter({ ...filter, kind: kind as GapFilter['kind'] })} />
          <FilterSelect name="状态" value={filter.status} options={GAP_STATUS} onChange={status => setFilter({ ...filter, status: status as GapFilter['status'] })} />
          <FilterSelect name="渠道" value={filter.channel} options={GAP_CHANNEL} wide onChange={channel => setFilter({ ...filter, channel: channel as GapFilter['channel'] })} />
        </div>
        {!report.items.length
          ? <p className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">这组筛选下没有话题。</p>
          : <div className="mt-5 min-w-0 data-table-scroll"><table className="data-table" aria-label="知识缺口前 20">
            <thead><tr>
              <th>话题</th><th className="data-col-secondary">样例问法</th><th className="data-num">次数</th>
              <th className="data-col-secondary">类型</th><th>状态</th><th>建议补法</th>
            </tr></thead>
            <tbody>{report.items.map(item => {
              const note = reappearLabel(item)
              return <tr key={item.id} data-gap-row={item.id}>
                <td>{item.topic}<span className="block text-[11px] text-muted-foreground sm:hidden">{kindLabel(item.kind)}</span></td>
                <td className="data-col-secondary">{item.samples.join(' / ')}</td>
                <td className="data-num">{item.count}</td>
                <td className="data-col-secondary">{kindLabel(item.kind)}</td>
                <td>
                  <Select value={item.status} disabled={saving === item.id} onValueChange={status => save(item, { status: status as GapStatus })}>
                    <SelectTrigger size="sm" className="w-[5.5rem]" aria-label={`${item.topic} 的状态`}><SelectValue /></SelectTrigger>
                    <SelectContent>{GAP_STATUS.map(([id, text]) => <SelectItem key={id} value={id}>{text}</SelectItem>)}</SelectContent>
                  </Select>
                  {note && <span className="block text-[11px] text-muted-foreground mt-1">{note}</span>}
                </td>
                <td>
                  <Select value={item.suggestion || 'none'} disabled={saving === item.id} onValueChange={next => save(item, { suggestion: (next === 'none' ? '' : next) as GapSuggestion })}>
                    <SelectTrigger size="sm" className="w-[5.5rem]" aria-label={`${item.topic} 的建议补法`}><SelectValue /></SelectTrigger>
                    <SelectContent>{GAP_SUGGESTION.map(([id, text]) => <SelectItem key={id || 'none'} value={id || 'none'}>{text}</SelectItem>)}</SelectContent>
                  </Select>
                </td>
              </tr>
            })}</tbody>
          </table></div>}
      </>}
    </MetricCard>
  </div>
}
