import { Badge } from '@/components/ui/badge'
import { MetricCard } from './MetricCard'
import { formatMelbourne } from './melbourne-time'
import { deltaText, metricsPath, toCsv } from './metrics-client'
import { useResource } from '../use-resource'
import {
  COST_EMPTY, combinedTotals, currentEmpty, formatCount, formatHit, groupHit, groupTotals, isModelMetrics, modelCostCsv,
  modelLabel, sideLabel, switchesEmpty, tokensEmpty, webTotals,
  type ChangeItem, type GroupModel, type ModelMetrics, type WebModel,
} from './model-metrics'

/**
 * 后台「数据」的「模型与成本」（#1097）。
 * 金额固定空状态，不估算。
 */
export function ModelCostTab({ from, to, ready }: { from: string; to: string; ready: boolean }) {
  const res = useResource<ModelMetrics>(ready ? metricsPath('model', from, to) : null, { validate: isModelMetrics })
  const data = res.data
  const loading = ready && res.loading && !data
  const error = data ? null : res.error?.message ?? null
  const usageEmpty = data ? tokensEmpty(data) : null
  if (!ready) {
    return <div className="data-stack">
      <p className="text-sm text-muted-foreground">先选择起止日期。</p>
      <CostCard from={from} to={to} asOf={null} onRetry={res.retry} />
    </div>
  }
  return <div className="data-stack">
    <MetricCard title="各模型 token" asOf={data?.asOf ?? null} loading={loading} error={error} onRetry={res.retry} empty={usageEmpty} csv={data && !usageEmpty ? { filename: csvName('各模型 token', from, to), text: tokensCsv(data) } : null}>
      {data && <TokenBody data={data} />}
    </MetricCard>
    <MetricCard title="网页端与群聊" asOf={data?.asOf ?? null} loading={loading} error={error} onRetry={res.retry} empty={usageEmpty} csv={data && !usageEmpty ? { filename: csvName('网页端与群聊', from, to), text: surfacesCsv(data) } : null}>
      {data && <div className="grid gap-4 mt-5 sm:grid-cols-2"><WebBlock rows={data.webModels} /><GroupBlock rows={data.groupModels} /></div>}
    </MetricCard>
    <MetricCard title="当前模型" asOf={data?.asOf ?? null} loading={loading} error={error} onRetry={res.retry} empty={data ? currentEmpty(data) : null} csv={data && !currentEmpty(data) ? { filename: csvName('当前模型', from, to), text: currentCsv(data) } : null}>
      {data && <CurrentBody data={data} />}
    </MetricCard>
    <MetricCard title="切换记录" asOf={data?.asOf ?? null} loading={loading} error={error} onRetry={res.retry} empty={data ? switchesEmpty(data) : null} csv={data && !switchesEmpty(data) ? { filename: csvName('切换记录', from, to), text: switchesCsv(data) } : null}>
      {data && <SwitchBody data={data} />}
    </MetricCard>
    <CostCard from={from} to={to} asOf={data?.asOf ?? null} onRetry={res.retry} />
  </div>
}

function CostCard({ from, to, asOf, onRetry }: { from: string; to: string; asOf: string | null; onRetry: () => void }) {
  return <MetricCard title="金额" asOf={asOf} loading={false} error={null} onRetry={onRetry} empty={null} csv={{ filename: csvName('金额', from, to), text: modelCostCsv() }}>
    <p role="status" className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">{COST_EMPTY}</p>
  </MetricCard>
}

function csvName(title: string, from: string, to: string): string {
  return `${title}-${from}-${to}.csv`
}

function TokenBody({ data }: { data: ModelMetrics }) {
  const all = combinedTotals(data)
  const web = webTotals(data.webModels).total
  const group = groupTotals(data.groupModels).total
  const hit = groupHit(data.groupModels)
  const rows = [
    ...data.webModels.map(row => ({ key: `web/${row.model ?? ''}`, label: modelLabel(row), surface: '网页', input: row.input.current, output: row.output.current, cacheRead: null as number | null, cacheWrite: null as number | null, total: row.input.current + row.output.current, hit: '—' })),
    ...data.groupModels.map(row => ({ key: `group/${row.provider}/${row.model}`, label: modelLabel(row), surface: '群聊', input: row.input.current, output: row.output.current, cacheRead: row.cacheRead.current, cacheWrite: row.cacheWrite.current, total: row.input.current + row.output.current + row.cacheRead.current + row.cacheWrite.current, hit: formatHit(row.cacheHit.current) })),
  ]
  return <>
    <p className="text-xs text-muted-foreground mt-2">缓存命中率只算群聊：缓存读取 /（未缓存输入 + 缓存读取）。网页端没有缓存计数。上一个等长区间 {data.previousFrom} – {data.previousTo}。</p>
    <div className="data-kpis">
      <Kpi label="合计 token" value={formatCount(all.current)} hint={`环比 ${deltaText({ value: all.current, previous: all.previous }, 'count')}`} />
      <Kpi label="网页端" value={formatCount(web.current)} hint={`环比 ${deltaText({ value: web.current, previous: web.previous }, 'count')}`} />
      <Kpi label="群聊" value={formatCount(group.current)} hint={`环比 ${deltaText({ value: group.current, previous: group.previous }, 'count')}`} />
      <Kpi label="缓存命中率" value={formatHit(hit.current)} hint={`上期 ${formatHit(hit.previous)}`} />
    </div>
    <p className="data-narrow-only text-xs text-muted-foreground mb-2">窄屏不显示输入、输出、缓存读取、缓存写入这四列。</p>
    <table className="data-table">
      <thead><tr>
        <th>模型</th><th className="data-col-source">来源</th>
        <th className="data-col-secondary">输入</th><th className="data-col-secondary">输出</th>
        <th className="data-col-secondary">缓存读取</th><th className="data-col-secondary">缓存写入</th>
        <th>合计</th><th>命中率</th>
      </tr></thead>
      <tbody>{rows.map(row => <tr key={row.key}>
        <td className="break-all">{row.label}</td>
        <td className="data-col-source">{row.surface}</td>
        <td className="data-col-secondary data-num">{formatCount(row.input)}</td>
        <td className="data-col-secondary data-num">{formatCount(row.output)}</td>
        <td className="data-col-secondary data-num">{row.cacheRead === null ? '—' : formatCount(row.cacheRead)}</td>
        <td className="data-col-secondary data-num">{row.cacheWrite === null ? '—' : formatCount(row.cacheWrite)}</td>
        <td className="data-num">{formatCount(row.total)}</td>
        <td className="data-num">{row.hit}</td>
      </tr>)}</tbody>
    </table>
  </>
}

function Kpi({ label, value, hint }: { label: string; value: string; hint: string }) {
  return <div className="min-w-0"><p className="text-xs text-muted-foreground mb-2">{label}</p><p className="text-3xl font-semibold tabular-nums tracking-tight">{value}</p><p className="text-[11px] text-muted-foreground mt-1">{hint}</p></div>
}

function WebBlock({ rows }: { rows: WebModel[] }) {
  const totals = webTotals(rows)
  return <Surface title="网页端" total={totals.total} cells={[
    ['输入', formatCount(totals.input.current)],
    ['输出', formatCount(totals.output.current)],
    ['轮次', formatCount(totals.turns.current)],
    ['缓存', '—'],
  ]} />
}

function GroupBlock({ rows }: { rows: GroupModel[] }) {
  const totals = groupTotals(rows)
  return <Surface title="群聊" total={totals.total} cells={[
    ['输入', formatCount(totals.input.current)],
    ['输出', formatCount(totals.output.current)],
    ['缓存读取', formatCount(totals.cacheRead.current)],
    ['缓存写入', formatCount(totals.cacheWrite.current)],
  ]} />
}

function Surface({ title, total, cells }: { title: string; total: { current: number; previous: number }; cells: [string, string][] }) {
  return <div className="min-w-0 border rounded-xl p-4">
    <p className="text-sm font-medium">{title}</p>
    <p className="text-2xl font-semibold tabular-nums mt-2">{formatCount(total.current)}</p>
    <p className="text-[11px] text-muted-foreground mt-1">环比 {deltaText({ value: total.current, previous: total.previous }, 'count')}</p>
    <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted-foreground">{cells.map(([label, value]) => <div key={label} className="flex justify-between gap-2 min-w-0"><dt>{label}</dt><dd className="tabular-nums text-foreground">{value}</dd></div>)}</dl>
  </div>
}

function CurrentBody({ data }: { data: ModelMetrics }) {
  const setting = data.setting
  const stamp = setting.updatedAt ? formatMelbourne(new Date(setting.updatedAt)) : null
  return <div className="mt-5">
    <div className="flex flex-wrap items-center gap-2"><p className="text-sm font-medium break-all">{setting.primary}</p>{setting.source === 'default' && <Badge variant="outline">未改过，用代码默认</Badge>}</div>
    <p className="text-xs text-muted-foreground mt-2">{setting.backup.length ? `备用 ${setting.backup.join('、')}` : '无备用'}{stamp ? ` · ${stamp}` : ''}</p>
  </div>
}

function SwitchBody({ data }: { data: ModelMetrics }) {
  return <>
    <p className="text-xs text-muted-foreground mt-2">切换记录不写群号，也不写是谁改的。本期 {formatCount(data.changes.current)} 次 · 环比 {deltaText({ value: data.changes.current, previous: data.changes.previous }, 'count')}</p>
    <ul className="mt-3 divide-y">{data.changes.items.map(item => <SwitchRow key={`${item.at}/${item.scope}/${sideLabel(item.scope, item.after)}`} item={item} />)}</ul>
  </>
}

function SwitchRow({ item }: { item: ChangeItem }) {
  return <li className="py-3 grid gap-1">
    <p className="text-xs text-muted-foreground tabular-nums">{formatMelbourne(new Date(item.at))} · {item.scope === 'default' ? '默认模型' : '群设置'}</p>
    <p className="text-sm break-all"><span className="text-muted-foreground">{sideLabel(item.scope, item.before)}</span><span className="mx-2 text-muted-foreground">改成</span>{sideLabel(item.scope, item.after)}</p>
  </li>
}

function tokensCsv(data: ModelMetrics): string {
  const web = data.webModels.map(row => ['网页', '', row.model ?? '未记录', row.input.current, row.output.current, '—', '—', row.turns.current, row.input.current + row.output.current, '—', row.input.previous + row.output.previous])
  const group = data.groupModels.map(row => ['群聊', row.provider, row.model, row.input.current, row.output.current, row.cacheRead.current, row.cacheWrite.current, '—', row.input.current + row.output.current + row.cacheRead.current + row.cacheWrite.current, formatHit(row.cacheHit.current), row.input.previous + row.output.previous + row.cacheRead.previous + row.cacheWrite.previous])
  return toCsv(['来源', '供应商', '模型', '输入', '输出', '缓存读取', '缓存写入', '轮次', '合计', '缓存命中率', '上期合计'], [...web, ...group])
}

function surfacesCsv(data: ModelMetrics): string {
  const web = webTotals(data.webModels)
  const group = groupTotals(data.groupModels)
  return toCsv(['来源', '输入', '输出', '缓存读取', '缓存写入', '合计', '上期合计'], [
    ['网页', web.input.current, web.output.current, '—', '—', web.total.current, web.total.previous],
    ['群聊', group.input.current, group.output.current, group.cacheRead.current, group.cacheWrite.current, group.total.current, group.total.previous],
  ])
}

function currentCsv(data: ModelMetrics): string {
  const setting = data.setting
  return toCsv(['主模型', '备用', '来源', '更新时间'], [[setting.primary, setting.backup.join('、'), setting.source === 'default' ? '代码默认' : '已保存', setting.updatedAt ?? '']])
}

function switchesCsv(data: ModelMetrics): string {
  const rows = data.changes.items.map(item => [item.at, item.scope === 'default' ? '默认模型' : '群设置', sideLabel(item.scope, item.before), sideLabel(item.scope, item.after)])
  return toCsv(['时间', '范围', '之前', '之后'], rows)
}
