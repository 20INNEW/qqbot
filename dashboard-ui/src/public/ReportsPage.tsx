import { NotFoundPage } from './NotFoundPage'
import { useEffect, useState } from 'react'
import { ArrowUpRight, BookMarked, Link2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { StateView } from '@/components/site/StateView'
import { SafeText } from '@/components/site/SafeText'
import { Mascot } from '@/components/site/Mascot'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import type { CitedMost, GroupReport, LevelUps, PageData, PublicEntry } from '@/types'
import { entrySourcesQuery, reportItemEntries } from './entries'
import { contentTitle, entryHref, qaHref, reportHref, topicItemHref } from './route'
import { ContributorName } from './ContributorName'
import { excerpt, publicText, reportHeading, reportLinkLabel } from './present'
import { Loaded, PageHead, Pager, SourceSheet } from './ui'
import { AskChips } from './AgentPanel'
import { useAgentPage } from './use-agent'
import { notePageContent, report, weeklyReportOpen } from './analytics'
import { useAccount } from './use-account'

const PAGE_SIZE = 15

export function ReportsPage({ id }: { id: string }) {
  return id ? <ReportDetail id={id} /> : <ReportList />
}

const overviewOf = (r: GroupReport) => r.digest?.overview != null ? publicText(r.digest.overview) : excerpt(r.content, 110)

/** Weekly reports only. Daily reports still go to the group and their links keep working, but they
 * are not listed on the site. */
function ReportList() {
  const [page, setPage] = useState(1)
  const res = useResource<PageData<GroupReport>>(`/api/public/reports?${new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), kind: 'weekly' })}`, { publicOnly: true, keep: true, validate: hasItems })
  const items = res.data?.items ?? []
  const featured = page === 1 ? items[0] : undefined
  const rest = items.filter(r => r !== featured)
  return (
    <div className="flex flex-col gap-8">
      <PageHead title="周报" description="每周的讨论摘要，每一条都能回到原始讨论。" />
      <Loaded res={res}>
        {featured && (
          <a href={reportHref(featured.id, featured.publicId)} className="flex flex-wrap gap-7 rounded-[26px] bg-secondary px-9 py-8 text-foreground no-underline">
            <Mascot mood="celebrate" size={112} />
            <span className="flex flex-[1_1_420px] flex-col gap-3">
              <span className="flex flex-wrap items-baseline gap-x-3.5 gap-y-2"><span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-bold text-primary-foreground">最新周报</span><span className="font-mono text-[13px] text-muted-foreground">{featured.from} – {featured.to}</span></span>
              <span className="font-heading text-3xl">{reportHeading(featured)}</span>
              <span className="text-base leading-7 text-muted-foreground">{overviewOf(featured)}</span>
              {featured.digest && <span className="flex flex-col gap-1.5 text-[15px]">{featured.digest.items.slice(0, 3).map((i, n) => <span key={i.sourceId}>{n + 1}. {publicText(i.title)}</span>)}</span>}
              <span className="text-[15px] font-bold text-link">读完整周报 →</span>
            </span>
          </a>
        )}
        {rest.length ? <section className="flex flex-col">
          {rest.map(r => (
            <a key={r.id} href={reportHref(r.id, r.publicId)} className="flex flex-wrap items-baseline gap-x-6 gap-y-1.5 border-t py-4.5 text-foreground no-underline">
              <span className="w-36 shrink-0 font-mono text-sm text-muted-foreground">{r.from.slice(5)} – {r.to.slice(5)}</span>
              <span className="flex flex-[1_1_420px] flex-col gap-1"><span className="text-[15px] font-bold">{reportHeading(r)}</span><span className="text-base leading-7 text-muted-foreground">{overviewOf(r)}</span></span>
              {r.digest && <span className="text-sm text-muted-foreground">{r.digest.items.length} 条</span>}
            </a>
          ))}
        </section> : !featured && <StateView kind="no-results" title="暂无已公开的周报" description="周报生成后会自动审核，通过后出现在这里。" />}
        {res.data && res.data.total > 0 && <Pager page={page} total={res.data.total} size={PAGE_SIZE} onPage={setPage} unit="期" />}
      </Loaded>
    </div>
  )
}

function ReportDetail({ id }: { id: string }) {
  const res = useResource<PageData<GroupReport>>(`/api/public/reports?id=${encodeURIComponent(id)}`, { publicOnly: true, validate: hasItems })
  const [sources, setSources] = useState<string[] | null>(null)
  const r = res.data?.items[0]
  const account = useAccount(), isAdmin = account.me?.isAdmin
  const context = r ? { kind: 'report' as const, id, title: reportHeading(r) } : null
  useAgentPage(context)
  useEffect(() => {
    if (account.loading) return
    const path = location.pathname + location.search
    if (r) document.title = contentTitle(reportHeading(r))
    if (r?.kind === 'weekly') {
      const detail = { type: '周报' as const, id: r.id, title: reportHeading(r), category: '周报' as const }
      report(weeklyReportOpen('weekly', r.id, detail, isAdmin))
      notePageContent(path, detail)
      return
    }
    report(weeklyReportOpen(r?.kind, r?.id, null, isAdmin))
    if (!res.loading) notePageContent(path, null)
  }, [r?.kind, r?.id, res.loading, account.loading, isAdmin])
  // Each item links the entry its Q&A became (#224).
  const digestItems = r?.digest?.items ?? []
  const entries = useResource<PageData<PublicEntry>>(entrySourcesQuery(digestItems.map(i => i.sourceId)), { publicOnly: true, validate: hasItems }).data?.items ?? []
  const linked = reportItemEntries(digestItems, entries)
  return (
    <div className="flex flex-col gap-7">
      <nav aria-label="面包屑" className="flex gap-2.5 text-sm text-muted-foreground"><a href="/reports" className="text-link">周报</a><span>/</span><span>{r?.kind === 'weekly' ? '周报' : '日报'}</span></nav>
      <Loaded res={res} skeleton={2}>
        {r ? (
          <article className="flex max-w-215 flex-col gap-8">
            <div className="flex flex-wrap items-center gap-5">
              <Mascot mood="celebrate" size={96} />
              <div className="flex flex-[1_1_360px] flex-col gap-2.5">
                <span className="font-mono text-[13px] text-muted-foreground">{r.kind === 'weekly' ? '周报' : '日报'} · {r.from === r.to ? r.from : `${r.from} – ${r.to}`} · 夹夹整理</span>
                <h1 className="font-heading text-[44px] leading-tight">{reportHeading(r)}</h1>
              </div>
            </div>
            {context && <AskChips context={context} />}
            {r.digest ? <>
              <p className="rounded-[20px] bg-secondary px-6.5 py-5.5 text-[19px] leading-relaxed">{publicText(r.digest.overview)}</p>
              <ol className="flex flex-col">
                {r.digest.items.map((item, n) => (
                  <li key={item.sourceId} className="flex gap-5 border-t py-6">
                    <span className="w-10 shrink-0 font-heading text-[28px] text-muted-foreground">{n + 1}</span>
                    <div className="flex min-w-0 flex-col gap-2.5">
                      <a href={item.discussionUrl} className="font-heading text-[22px] leading-snug text-foreground no-underline">{publicText(item.title)}</a>
                      <span className="text-base leading-7 text-muted-foreground">{publicText(item.reason)}</span>
                      {linked.get(item.sourceId)?.map(e => <a key={e.id} href={entryHref(e.id, e.path)} className="flex items-center gap-1.5 text-sm text-link"><BookMarked className="size-3.5 shrink-0" />已整理成答案：{e.title}</a>)}
                      <span className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                        <a href={item.discussionUrl} className="font-bold text-link">{reportLinkLabel(item.discussionUrl)}</a>
                        {item.originalUrls.map((url, i) => <a key={url} href={url} target="_blank" rel="noopener noreferrer nofollow" className="text-link">原文{item.originalUrls.length > 1 ? ` ${i + 1}` : ''}<ArrowUpRight className="ml-0.5 inline size-3" /></a>)}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            </> : <div className="text-base leading-8"><SafeText text={r.content} /></div>}
            {!!r.citedMost?.length && <CitedMostSection items={r.citedMost} />}
            {r.levelUps && <LevelUpsSection ups={r.levelUps} />}
            <div className="flex flex-wrap gap-3 border-t pt-5">
              <Button variant="outline" onClick={() => setSources(r.sourceIds)}><Link2 className="size-4" />查看这一期的来源</Button>
            </div>
          </article>
        ) : <NotFoundPage />}
      </Loaded>
      <SourceSheet title={r ? `${reportHeading(r)} 的来源` : '来源'} ids={sources} onClose={() => setSources(null)} />
    </div>
  )
}

/** #734: the week's most cited messages, naming only people who turned attribution on. */
function CitedMostSection({ items }: { items: CitedMost[] }) {
  return (
    <section className="flex flex-col gap-4 rounded-[20px] bg-sky-soft px-6.5 py-5.5">
      <h2 className="font-heading text-2xl">本周被引用最多的发言</h2>
      <ol className="flex flex-col gap-3.5">
        {items.map(c => (
          <li key={c.id} className="flex flex-col gap-1 text-base leading-7">
            <span><ContributorName person={{ name: c.name, profile: c.profile }} /><span className="text-muted-foreground"> · 被 {c.count} 个答案引用</span></span>
            <a href={c.kind === 'qa' ? qaHref(c.id, c.path) : topicItemHref({ kind: 'discussion', id: c.id })} className="text-foreground no-underline [overflow-wrap:anywhere] hover:underline">「{publicText(c.text)}」</a>
          </li>
        ))}
      </ol>
      <span className="text-sm text-muted-foreground">只列出在工作台开启了署名的群友。</span>
    </section>
  )
}

/** #741: who reached a new level this week. Named only with attribution on; everyone else is a count. */
function LevelUpsSection({ ups }: { ups: LevelUps }) {
  return (
    <section className="flex flex-col gap-3 rounded-[20px] border px-6.5 py-5">
      <h2 className="font-heading text-2xl">本周升级的人</h2>
      {!!ups.named.length && (
        <ul className="flex flex-wrap gap-x-5 gap-y-2 text-base">
          {ups.named.map(u => <li key={u.name}><ContributorName person={{ name: u.name, profile: u.profile }} /><span className="text-muted-foreground"> 升到「{u.level}」</span></li>)}
        </ul>
      )}
      {ups.others > 0 && <span className="text-base text-muted-foreground">{ups.named.length ? `另有 ${ups.others} 位群友升级。` : `${ups.others} 位群友升了一级。`}</span>}
      <span className="text-sm text-muted-foreground">等级只按被整理进答案的发言、公开的面经和入群时间计算。只点名开启了署名的群友。</span>
    </section>
  )
}
