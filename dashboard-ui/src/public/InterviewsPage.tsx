import { NotFoundPage } from './NotFoundPage'
import { useEffect, useState } from 'react'
import { BookMarked, Repeat, Search } from 'lucide-react'
import { CopyLabel } from '@/components/site/CopyLabel'
import { useCopy } from '@/lib/use-copy'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { StateView } from '@/components/site/StateView'
import { ChoiceSelect } from '@/components/site/ChoiceSelect'
import { Mascot } from '@/components/site/Mascot'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import { chipClass } from '@/site-presets'
import type { EntryRef, InterviewResults, RecurringQuestion } from '@/types'
import { entryHref, interviewHref } from './route'
import { interviewCount, questionSearch } from './entries'
import { interviewTags } from './present'
import { Loaded, PageHead, Pager } from './ui'
import { SearchLimited, useSearchLimit } from './search-limit'
import { AskChips, AskHowToSubmit } from './AgentPanel'
import { useAgentPage } from './use-agent'
import { contentOpen, notePageContent, report } from './analytics'
import { useAccount } from './use-account'

const PAGE_SIZE = 15 // fixed by the interviews API

/** The paste-able shape of a submission (#1335). Synthetic placeholders only. */
export const SUBMIT_EXAMPLE = '投稿公开面经：\n公司：某某科技\n岗位：后端开发\n轮次：二面\n题目：\n1. 如何设计一个限流器？\n2. 说说缓存击穿和缓存穿透的区别'
const HOW_TO_SUBMIT = '我想投稿面经，应该怎么投？需要写哪些信息？请按公司、岗位、轮次、题目给我一个示例。'

/** Nothing has been published: an unfiltered, settled list with total 0. A filtered empty result is not this (#1335). */
export function noInterviewsYet(data: { total?: number } | undefined, filtered: boolean): boolean {
  return !filtered && !!data && data.total === 0
}

function EmptyInterviews() {
  return (
    <div className="flex flex-col items-start gap-5 rounded-[20px] bg-secondary px-6 py-7" data-empty="interviews">
      <StateView kind="no-results" title="还没有公开的面经" description="第一篇投稿审核通过后会出现在这里。搜索和筛选在有面经之后才会出现。" />
      <p className="max-w-xl text-sm leading-relaxed text-muted-foreground">未知的信息不补写。找面试经验可以先看<a href="/topics/career-learning" className="text-link">求职与学习</a>。</p>
      {/* The page header already says where and how to submit (#1424); only the example and the entry live here. */}
      <section aria-label="投稿示例" className="flex w-full max-w-xl flex-col gap-3">
        <pre className="overflow-x-auto whitespace-pre-wrap rounded-xl border bg-card px-4 py-3 text-sm leading-relaxed" aria-label="投稿示例">{SUBMIT_EXAMPLE}</pre>
        <AskHowToSubmit prompt={HOW_TO_SUBMIT} />
      </section>
    </div>
  )
}

export function InterviewsPage({ id }: { id: string }) {
  return id ? <InterviewDetail id={id} /> : <InterviewList />
}


function InterviewList() {
  const linked = (new URLSearchParams(location.search).get('q') ?? '').trim().slice(0, 120)
  const [q, setQ] = useState(linked), [draft, setDraft] = useState(linked), [company, setCompany] = useState(''), [role, setRole] = useState(''), [round, setRound] = useState(''), [page, setPage] = useState(1)
  const res = useResource<InterviewResults>(`/api/public/interviews?${new URLSearchParams({ q, company, role, round, page: String(page) })}`, { publicOnly: true, keep: true, cache: 'no-store', validate: hasItems })
  const limited = useSearchLimit(res, 'interviews', q)
  const recurring = useResource<{ items: RecurringQuestion[] }>('/api/public/interviews?view=recurring', { publicOnly: true, cache: 'no-store', validate: hasItems }).data?.items ?? []
  const data = res.data, filtered = !!(q || company || role || round)
  const empty = noInterviewsYet(data, filtered) && !res.error
  // No controls until the first answer: they would flash, then vanish on an empty site (#1424). Filter changes keep the old data, so this is only the first load.
  const firstLoad = res.loading && !data
  // A recurring question searches every interview for it, so the filters are cleared. On narrow
  // screens the aside sits below the list, so go back up to the results.
  const searchFor = (text: string) => { const s = questionSearch(text); setDraft(s); setQ(s); setCompany(''); setRole(''); setRound(''); setPage(1); window.scrollTo({ top: 0 }) }
  return (
    <div className="flex flex-col gap-6">
      <PageHead title="面经" description="群友投稿，自动整理和审核后公开。未知的信息不补写，审核也不等于事实核验。"
        aside={<div className="flex max-w-90 items-center gap-3 rounded-2xl border bg-card px-4 py-3"><Mascot mood="calm" size={36} /><span className="text-sm leading-relaxed">想投稿？在群里或已授权的私聊里，发「投稿公开面经：」加上正文。</span></div>} />
      {firstLoad ? <div data-loading="interviews" className="flex flex-col gap-6"><div aria-hidden className="h-[78px] border-y py-4"><Skeleton className="h-11 w-full rounded-xl" /></div><Loaded res={res}>{null}</Loaded></div> : empty ? <EmptyInterviews /> : <>
      <div className="flex flex-wrap items-center gap-3 border-y py-4">
        <form role="search" className="flex min-w-0 flex-[1_1_300px] items-center gap-2.5 rounded-xl border bg-card px-3.5" onSubmit={e => { e.preventDefault(); setQ(draft.trim()); setPage(1) }}>
          <label htmlFor="iv-q" className="sr-only">搜索面经</label>
          <Search className="size-[18px] text-muted-foreground" />
          <input id="iv-q" type="search" maxLength={120} value={draft} onChange={e => setDraft(e.target.value)} placeholder="搜索面试问题、公司或岗位" className="h-11 min-w-0 flex-1 bg-transparent text-[15px] outline-none pointer-coarse:text-base" />
          <Button type="submit" variant="ghost" size="sm">搜索</Button>
        </form>
        <ChoiceSelect label="公司" value={company} onChange={v => { setCompany(v); setPage(1) }} allLabel="全部公司" options={(data?.companies ?? []).map(c => ({ value: c, label: c }))} width="w-40" height="h-11" />
        <ChoiceSelect label="岗位" value={role} onChange={v => { setRole(v); setPage(1) }} allLabel="全部岗位" options={(data?.roles ?? []).map(r => ({ value: r, label: r }))} width="w-40" height="h-11" />
        <ChoiceSelect label="轮次" value={round} onChange={v => { setRound(v); setPage(1) }} allLabel="全部轮次" options={(data?.rounds ?? []).map(r => ({ value: r, label: r }))} width="w-32" height="h-11" />
      </div>
      <div className="flex flex-wrap items-start gap-x-12 gap-y-8">
        <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-6">
          {limited ? <SearchLimited /> : <Loaded res={res}>
            {data?.items.length ? <div className="flex flex-col">{data.items.map(v => (
              <a key={v.id} href={interviewHref(v.id)} className="flex flex-col gap-3 border-b py-5.5 text-foreground no-underline">
                <span className="flex flex-wrap justify-between gap-x-4 gap-y-2"><span className="font-heading text-[21px]">{v.title || '面试经历'}</span><span className="font-mono text-[13px] text-muted-foreground">{[v.company, v.role, v.round].filter(Boolean).join(' · ') || '未注明'} · {v.date || '日期未注明'} · {v.questions.length} 道题</span></span>
                <span className="flex flex-wrap gap-2">{interviewTags(v.questions).map(t => <span key={t} className="rounded-lg bg-chip-career px-2.5 py-1 text-sm">{t}</span>)}</span>
              </a>
            ))}</div> : <StateView kind="no-results" title={filtered ? '没有匹配的面经' : '还没有公开的面经'} description={filtered ? '换个关键词或筛选条件试试。' : '第一篇投稿审核通过后会出现在这里。'} />}
            {data && data.total > 0 && <Pager page={page} total={data.total} size={PAGE_SIZE} onPage={setPage} unit="篇" />}
          </Loaded>}
        </div>
        {recurring.length > 0 && <Recurring items={recurring} onSearch={searchFor} />}
      </div>
      </>}
    </div>
  )
}

/** Beside the list on wide screens, below it on narrow ones (#224). */
function Recurring({ items, onSearch }: { items: RecurringQuestion[]; onSearch: (text: string) => void }) {
  return (
    <aside aria-labelledby="iv-recurring" className="flex flex-[1_1_280px] flex-col gap-3 rounded-[20px] bg-secondary px-6 py-5.5">
      <h2 id="iv-recurring" className="flex items-center gap-2 font-heading text-xl"><Repeat className="size-4.5" />反复被问到的题</h2>
      <p className="text-sm leading-relaxed text-muted-foreground">在好几篇面经里都出现过。点题目，看问到它的面经。</p>
      <ol className="flex flex-col">{items.map(item => (
        <li key={item.text} className="flex flex-col gap-1.5 border-t py-3.5">
          <button type="button" onClick={() => onSearch(item.text)} className="cursor-pointer text-left text-[15px] leading-snug hover:text-link">{item.text}</button>
          <span className="flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
            <span>{interviewCount(item.count)}</span>
            {item.entry && <a href={entryHref(item.entry.id)} className="text-link">答案：{item.entry.title}</a>}
          </span>
        </li>
      ))}</ol>
    </aside>
  )
}

/** Knowledge-base entries matched to one question; links only, the entry page has the rest. */
function EntryChips({ refs }: { refs: EntryRef[] }) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-[13px] text-muted-foreground">对应答案</span>
      {refs.map(e => <a key={e.id} href={entryHref(e.id)} className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-sm text-foreground no-underline ${chipClass(e.type)}`}><BookMarked className="size-3.5" />{e.title}</a>)}
    </span>
  )
}

function InterviewDetail({ id }: { id: string }) {
  const res = useResource<InterviewResults>(`/api/public/interviews?${new URLSearchParams({ id })}`, { publicOnly: true, cache: 'no-store', validate: hasItems })
  const item = res.data?.items[0], related = res.data?.related ?? {}
  const account = useAccount(), isAdmin = account.me?.isAdmin
  const context = item ? { kind: 'interview' as const, id: item.id, title: item.title || [item.company, item.role, item.round].filter(Boolean).join(' · ') || '面试经历' } : null
  useAgentPage(context)
  useEffect(() => {
    if (account.loading) return
    const path = location.pathname + location.search
    if (item) {
      const detail = { type: '面经' as const, id: item.id, title: item.title || '面试经历', category: item.company || '面经' }
      report(contentOpen('面经', item.id, detail, isAdmin))
      notePageContent(path, detail)
      return
    }
    if (!res.loading) notePageContent(path, null)
  }, [item?.id, res.loading, account.loading, isAdmin])
  const link = useCopy('复制受限，请直接复制地址栏里的链接')
  return (
    <div className="flex flex-col gap-7">
      <nav aria-label="面包屑" className="flex gap-2.5 text-sm text-muted-foreground"><a href="/interviews" className="text-link">面经</a><span>/</span><span>详情</span></nav>
      <Loaded res={res} skeleton={2}>
        {item ? (
          <div className="flex flex-wrap gap-x-14 gap-y-10">
            <article className="flex min-w-0 max-w-215 flex-[999_1_560px] flex-col gap-8">
              <div className="flex flex-col gap-3.5">
                <h1 className="font-heading text-[42px] leading-tight">{item.title || '面试经历'}</h1>
                <span className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-muted-foreground"><span>{[item.company, item.role, item.round].filter(Boolean).join(' · ') || '公司和岗位未注明'}</span><span>·</span><span>{item.date || '日期未注明'}</span><span>·</span><span>群友投稿，已匿名</span></span>
              </div>
              {context && <AskChips context={context} />}
              {([['面试题', item.questions], ['反问', item.reverseQuestions], ['投稿人的经验', item.experience]] as const).map(([label, list]) => list.length > 0 && (
                <section key={label} className="flex flex-col gap-3.5">
                  <h2 className="font-heading text-2xl">{label}</h2>
                  <ol className="flex flex-col">{list.map((text, i) => {
                    const refs = list === item.questions ? related[i] ?? [] : []
                    return <li key={i} className="flex gap-4 border-t py-4"><span className="w-8 shrink-0 font-mono text-[15px] text-muted-foreground">{String(i + 1).padStart(2, '0')}</span><span className="flex min-w-0 flex-col gap-2.5"><span className="text-[17px] leading-7 whitespace-pre-wrap">{text}</span>{refs.length > 0 && <EntryChips refs={refs} />}</span></li>
                  })}</ol>
                </section>
              ))}
            </article>
            <aside className="flex flex-[1_1_300px] flex-col gap-4">
              <Button variant="outline" onClick={() => void link.copy(location.href)}><CopyLabel state={link.state} idle="复制面经链接" /></Button>
              <section className="flex flex-col gap-2 rounded-[20px] bg-secondary px-6 py-5.5 text-sm leading-relaxed text-muted-foreground">
                <span className="font-bold text-foreground">这是你投的？</span>
                在 QQ 里发「查询我的面经」查看状态，再发「撤回我的面经 ID」撤回，这一篇会马上下线。也可以联系管理员处理。
              </section>
            </aside>
          </div>
        ) : <NotFoundPage />}
      </Loaded>
    </div>
  )
}
