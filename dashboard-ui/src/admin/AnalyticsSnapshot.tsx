import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { isObject } from '../api'
import { useResource } from '../use-resource'
import { NUM_CELL, NUM_HEAD, TIER_LABEL, TOOL_NAME_CELL, formatRate, windowLabel, isMcpUsage, type McpUsagePayload, type McpWindowView } from './mcp-usage'

/**
 * #1092: the admin trends page reads GET /api/admin/analytics-snapshot. The numbers are the nightly
 * snapshot (Melbourne day). This page does not ask the analytics host itself.
 */
type Term = { term: string; count: number }
type Step = { step: string; visitors: number }
type SnapshotJson = {
  northStar: { openedOrAnswered: number; openedOrAnsweredAccounts: number; confirmedUseful: number }
  funnel: { login: Step[]; ask: Step[] }
  topQuestions: Term[]
  topZeroTerms: Term[]
  sources: { byKind: Record<string, number> }
  topPages: { path: string; count: number }[]
}
type Item = {
  day: string
  visitors: number
  pageviews: number
  excluded_sessions: number
  ask_questions: number
  ask_successes: number
  ask_failures: number
  ask_rate_limited: number
  ask_first_token_ms_median: number | null
  ask_total_ms_median: number | null
  ask_empty_retrieval: number
  ask_entry_bottom_right: number
  ask_entry_top_bar: number
  ask_entry_home: number
  searches: number
  searches_zero_result: number
  note: string
  basis_version: string
  json: SnapshotJson
}
type Payload = { from: string; to: string; asOf: string | null; items: Item[] }

const SOURCE_KINDS = ['搜索引擎', 'AI 搜索', 'QQ', '其他外链', '直接']
const isStep = (v: unknown): v is Step => isObject(v) && typeof (v as Step).step === 'string' && typeof (v as Step).visitors === 'number'
const isTerm = (v: unknown): v is Term => isObject(v) && typeof (v as Term).term === 'string' && typeof (v as Term).count === 'number'
const isItem = (v: unknown): v is Item => {
  if (!isObject(v)) return false
  const item = v as Item
  return typeof item.day === 'string' && typeof item.visitors === 'number' && isObject(item.json)
    && isObject(item.json.northStar) && isObject(item.json.funnel)
    && Array.isArray(item.json.funnel.login) && Array.isArray(item.json.funnel.ask)
    && Array.isArray(item.json.topQuestions) && isObject(item.json.sources)
}
const isPayload = (v: unknown): v is Payload => isObject(v) && Array.isArray((v as Payload).items) && (v as Payload).items.every(isItem)
const secs = (ms: number | null) => ms === null ? '—' : `${(ms / 1000).toFixed(1)} 秒`
const latestOf = (items: Item[]) => [...items].sort((a, b) => a.day < b.day ? -1 : 1).at(-1)

export function AnalyticsSnapshot({ revision }: { revision?: number }) {
  return <><SiteSnapshot revision={revision} /><McpUsage revision={revision} /></>
}

function SiteSnapshot({ revision }: { revision?: number }) {
  const res = useResource<Payload>('/api/admin/analytics-snapshot', { revision, validate: isPayload })
  if (res.loading) return <div className="mt-6"><Skeleton className="h-64" /></div>
  if (!res.data) return res.error ? <p className="text-xs text-muted-foreground mt-6">网站快照暂不可用。<Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={res.retry}>重试</Button></p> : null
  const latest = latestOf(res.data.items)
  if (!latest) return <p className="text-sm text-muted-foreground mt-6 p-5 border rounded-xl">还没有快照。</p>
  const { json } = latest
  const star = json.northStar
  return <Card className="mt-6 min-w-0"><CardContent className="p-6">
    <h2 className="font-semibold">网站快照</h2>
    <p className="text-xs text-muted-foreground mt-2">截至 {latest.day} 日快照（墨尔本） · 口径 {latest.basis_version} · 已排除 {latest.excluded_sessions} 个会话</p>
    {res.data.items.length > 1 && <p className="text-[11px] text-muted-foreground mt-1">近 7 天有 {res.data.items.length} 天快照，下面是最新一天。</p>}
    {latest.note && <p className="text-[11px] text-muted-foreground mt-1">{latest.note}</p>}
    <div className="grid grid-cols-2 gap-4 my-5 lg:grid-cols-4">
      <Stat label="访客" value={latest.visitors} hint={`页面访问 ${latest.pageviews}`} />
      <Stat label="打开或回答" value={star.openedOrAnswered} hint={`登录账号 ${star.openedOrAnsweredAccounts}`} />
      <Stat label="确认有用" value={star.confirmedUseful} />
      <Stat label="站内搜索" value={latest.searches} hint={`零结果 ${latest.searches_zero_result}`} />
    </div>
    <div className="grid min-w-0 gap-6 lg:grid-cols-2">
      <section className="min-w-0">
        <h3 className="text-sm font-medium">问夹夹</h3>
        <p className="text-xs text-muted-foreground mt-2">提问 {latest.ask_questions} · 成功 {latest.ask_successes} · 失败 {latest.ask_failures} · 限流（429）{latest.ask_rate_limited}</p>
        <p className="text-xs text-muted-foreground mt-1">首字中位数 {secs(latest.ask_first_token_ms_median)} · 完整回答中位数 {secs(latest.ask_total_ms_median)} · 检索为空 {latest.ask_empty_retrieval}</p>
        <p className="text-xs text-muted-foreground mt-1">入口 首页 {latest.ask_entry_home} · 右下角 {latest.ask_entry_bottom_right} · 顶栏 {latest.ask_entry_top_bar}</p>
        <TermList title="热门问题" rows={json.topQuestions.filter(isTerm)} empty="这一天没有可展示的问题。" />
      </section>
      <section className="min-w-0">
        <h3 className="text-sm font-medium">来源</h3>
        <p className="text-xs text-muted-foreground mt-2">{SOURCE_KINDS.map(k => `${k} ${json.sources.byKind[k] ?? 0}`).join(' · ')}</p>
        <TermList title="零结果搜索" rows={json.topZeroTerms.filter(isTerm)} empty="没有零结果词。" />
        <div className="mt-4 min-w-0 overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead><tr className="text-xs text-muted-foreground text-left"><th className="font-normal py-1.5">漏斗</th><th className="font-normal py-1.5 text-right">人数</th></tr></thead>
            <tbody>{[...json.funnel.login, ...json.funnel.ask].filter(isStep).map(s => <tr key={s.step} className="border-t"><td className="py-1.5 pr-3">{s.step}</td><td className="py-1.5 text-right">{s.visitors}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
    </div>
  </CardContent></Card>
}

function Stat({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return <div className="min-w-0"><p className="text-xs text-muted-foreground mb-2">{label}</p><p className="text-3xl font-semibold tabular-nums">{value}</p>{hint && <p className="text-[11px] text-muted-foreground mt-1">{hint}</p>}</div>
}

function TermList({ title, rows, empty }: { title: string; rows: Term[]; empty: string }) {
  return <div className="mt-4 min-w-0">
    <h3 className="text-xs text-muted-foreground">{title}</h3>
    {rows.length ? <ul className="mt-2 space-y-1 text-sm">{rows.slice(0, 10).map(r => <li key={r.term} className="flex justify-between gap-3 border-t py-1"><span className="min-w-0 truncate">{r.term}</span><span className="tabular-nums">{r.count}</span></li>)}</ul> : <p className="text-xs text-muted-foreground mt-2">{empty}</p>}
  </div>
}

/** #1541: MCP 使用情况，读 mcp_usage_daily 的汇总。只显示计数，不显示账号标识、查询词或内容 id。 */
function McpUsage({ revision }: { revision?: number }) {
  const res = useResource<McpUsagePayload>('/api/admin/mcp-usage', { revision, validate: isMcpUsage })
  if (res.loading) return <div className="mt-6"><Skeleton className="h-48" /></div>
  if (!res.data) return res.error ? <p className="text-xs text-muted-foreground mt-6">MCP 用量暂不可用。<Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={res.retry}>重试</Button></p> : null
  const { week, month } = res.data.windows
  return <Card className="mt-6 min-w-0"><CardContent className="p-6">
    <h2 className="font-semibold">MCP</h2>
    <p className="text-xs text-muted-foreground mt-2">截至 {res.data.asOf}（UTC） · 活跃 = 窗口内至少一次成功取得内容的客户端，去重后只记数</p>
    <div className="grid grid-cols-2 gap-4 my-5 lg:grid-cols-4">
      <Stat label={windowLabel(7)} value={week.activeClients} hint={`调用 ${week.calls}`} />
      <Stat label={windowLabel(30)} value={month.activeClients} hint={`调用 ${month.calls}`} />
      <div className="min-w-0"><p className="text-xs text-muted-foreground mb-2">近 7 天零结果率</p><p className="text-3xl font-semibold tabular-nums">{formatRate(week.zeroRate)}</p><p className="text-[11px] text-muted-foreground mt-1">零结果 {week.zeroResults}</p></div>
      <div className="min-w-0"><p className="text-xs text-muted-foreground mb-2">被限流次数</p><p className="text-3xl font-semibold">—</p><p className="text-[11px] text-muted-foreground mt-1">暂无计数</p></div>
    </div>
    <div className="grid min-w-0 gap-6 lg:grid-cols-2">
      <McpTools title="近 7 天按工具" w={week} />
      <McpTools title="近 30 天按工具" w={month} />
    </div>
    <div className="mt-6 min-w-0 overflow-x-auto">
      <table className="w-full text-sm tabular-nums">
        <thead><tr className="text-xs text-muted-foreground text-left"><th className="font-normal py-1.5">近 7 天按层级</th><th className={NUM_HEAD}>调用</th><th className={NUM_HEAD}>零结果</th><th className={NUM_HEAD}>周活</th></tr></thead>
        <tbody>{week.tiers.map(t => <tr key={t.tier} className="border-t"><td className="py-1.5 pr-3">{TIER_LABEL[t.tier] ?? t.tier}</td><td className="py-1.5 text-right">{t.calls}</td><td className="py-1.5 text-right">{t.zeroResults}</td><td className="py-1.5 text-right">{t.activeClients}</td></tr>)}</tbody>
      </table>
      <p className="text-[11px] text-muted-foreground mt-2">同一客户端可出现在多个层级，层级周活不能相加。{week.legacyAnonymousClients > 0 && `历史匿名层周活 ${week.legacyAnonymousClients}，不与账号相加。`}</p>
    </div>
  </CardContent></Card>
}

function McpTools({ title, w }: { title: string; w: McpWindowView }) {
  return <div className="min-w-0 overflow-x-auto">
    <table className="w-full text-sm tabular-nums">
      <thead><tr className="text-xs text-muted-foreground text-left"><th className="font-normal py-1.5">{title}</th><th className={NUM_HEAD}>调用</th><th className={NUM_HEAD}>零结果</th><th className={NUM_HEAD}>零结果率</th></tr></thead>
      <tbody>{w.tools.length ? w.tools.map(t => <tr key={t.tool} className="border-t"><td className={TOOL_NAME_CELL}>{t.tool}</td><td className={NUM_CELL}>{t.calls}</td><td className={NUM_CELL}>{t.zeroResults}</td><td className={NUM_CELL}>{formatRate(t.zeroRate)}</td></tr>) : <tr className="border-t"><td colSpan={4} className="py-1.5 text-xs text-muted-foreground">这段时间没有调用。</td></tr>}</tbody>
    </table>
  </div>
}
