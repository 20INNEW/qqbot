import { Fragment } from 'react'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import { Mascot } from '@/components/site/Mascot'
import { EntryCard } from '@/components/site/EntryCard'
import type { EntryStats, GroupReport, InterviewResults, PageData, PublicEntry, TopicSummary } from '@/types'
import { entryHref, interviewHref, reportHref } from './route'
import { visibleHomeBlocks, type SectionOpen } from './nav-presence'
import { entryCard, hotTopicNote } from './entries'
import { excerpt, interviewTags, publicText, reportHeading } from './present'
import { Loaded, SectionHead } from './ui'
import { FolderCard } from './TopicFolder'
import { AskHome } from './AskHome'

const opts = { publicOnly: true, validate: hasItems }
// Layout rows share the width (auto-fit); card rows keep their column width when there are few
// cards (auto-fill), so a lone card never stretches across the page.
const grid = (min: number) => ({ gridTemplateColumns: `repeat(auto-fit, minmax(min(${min}px, 100%), 1fr))` })
const cards = (min: number) => ({ gridTemplateColumns: `repeat(auto-fill, minmax(min(${min}px, 100%), 1fr))` })

/** Visitor home: the knowledge base leads (answers, topics), and there is only this one layout (#900).
 * When entry-stats fails or is empty, each block shows its own empty or error state; nothing switches
 * back to an older page. Interviews and the weekly
 * report appear only while those sections are open (#449). */
export function HomePage({ stats, joinable = false, sections, loginHref = '', signedIn = false }: { stats?: EntryStats; joinable?: boolean; sections: SectionOpen; loginHref?: string; signedIn?: boolean }) {
  // No login banner here (it used to sit above, #475): the header's 登录 is the one place, and the conversation
  // asks for it once the free question is used.
  return <KnowledgeHome stats={stats} joinable={joinable} sections={sections} signedIn={signedIn} loginHref={loginHref} />
}

function KnowledgeHome({ stats, joinable, sections, signedIn, loginHref }: { stats?: EntryStats; joinable: boolean; sections: SectionOpen; signedIn: boolean; loginHref: string }) {
  const latest = useResource<PageData<PublicEntry>>('/api/public/entries?page=1&pageSize=3', opts)
  const topics = useResource<{ items: TopicSummary[] }>('/api/public/topics', opts)
  const debate = useResource<PageData<PublicEntry>>('/api/public/entries?page=1&pageSize=1&type=discussion', opts).data?.items[0]
  const answers = latest.data?.items ?? []
  const shown = (topics.data?.items ?? []).filter(t => t.entryCount > 0).slice(0, 3)
  return (
    <div className="flex flex-col gap-18">
      <AskHome stats={stats} signedIn={signedIn} loginHref={loginHref} />

      <section className="flex flex-col gap-6">
        <SectionHead title="最新答案" note="夹夹从群里的讨论中整理出来的" link={{ href: '/entries', label: '看全部答案' }} />
        <Loaded res={latest} skeleton={1}>
          {/* No answers yet: the block says so (#900: each block has its own empty state), never a heading over nothing. */}
          {answers.length
            ? <div className="grid gap-5" style={cards(320)}>{answers.map(e => <EntryCard key={e.id} entry={entryCard(e)} />)}</div>
            : <p className="rounded-[20px] border border-dashed px-6 py-5 text-[15px] leading-7 text-muted-foreground">第一批答案还在整理。先去<a href="/discussions" className="font-bold text-link">原始讨论</a>看看大家在聊什么。</p>}
        </Loaded>
      </section>

      {!!shown.length && (
        <section className="flex flex-col gap-6">
          <SectionHead title="按专题看" note="答案按方向归进文件夹，有的能从头读到尾" link={{ href: '/topics', label: '看全部话题' }} />
          <div className="grid gap-x-7 gap-y-9" style={cards(380)}>
            {shown.map((t, i) => <FolderCard key={t.id} topic={t} index={i} />)}
          </div>
        </section>
      )}

      {debate?.discussion && (
        <section className="flex flex-col gap-4">
          {/* 观点对比 (#905): 群友讨论 now means only a raw standalone message. */}
          <SectionHead title="观点对比" note="不只是问夹夹：群友之间的不同看法，夹夹把各方理由列在一起" link={{ href: '/entries?type=discussion', label: '更多观点对比' }} />
          <a href={entryHref(debate.id, debate.path)} className="flex flex-col gap-4 rounded-[22px] border bg-card p-7 text-foreground no-underline hover:border-filo-sky">
            <span className="font-heading text-2xl leading-snug">{debate.title}</span>
            <span className="grid gap-3" style={grid(260)}>
              {debate.discussion.sides.slice(0, 2).map((side, i) => (
                <span key={i} className="flex flex-col gap-1 rounded-2xl bg-secondary px-4.5 py-3.5 text-[15px] leading-relaxed"><strong>{side.label}</strong><span className="text-muted-foreground">{side.reasons[0]}</span></span>
              ))}
            </span>
            <span className="text-[13px] text-muted-foreground">{debate.discussion.sides.length} 方观点 · 夹夹整理了各方的理由{debate.discussion.consensus && '和共识'}</span>
          </a>
        </section>
      )}

      <InterviewsAndWeekly sections={sections} />

      {!!stats?.total && (
        <StatsRow note={hotTopicNote(stats.hotTopics)} cells={[['答案', stats.total], ['本周新增', stats.newThisWeek], ['本周更新', stats.updatedThisWeek]]} />
      )}
      <JoinCard joinable={joinable} />
    </div>
  )
}

function InterviewsAndWeekly({ sections }: { sections: SectionOpen }) {
  const blocks = visibleHomeBlocks(sections)
  const interviews = useResource<InterviewResults>(sections.interviews ? '/api/public/interviews?page=1' : null, opts)
  const weekly = useResource<PageData<GroupReport>>(sections.reports ? '/api/public/reports?page=1&pageSize=1&kind=weekly' : null, opts)
  const report = weekly.data?.items[0]
  if (!blocks.length) return null
  return (
    <section className="grid gap-6" style={grid(520)}>
      {sections.interviews && <div className="flex flex-col gap-3.5 rounded-[22px] border bg-card p-7">
        <div className="flex items-baseline justify-between"><h2 className="font-heading text-2xl">面经</h2><a href="/interviews" className="text-sm text-link">全部面经 →</a></div>
        <p className="text-sm text-muted-foreground">群友投稿，按公司、岗位和轮次整理</p>
        <Loaded res={interviews} skeleton={1}>
          {interviews.data?.items.length ? interviews.data.items.slice(0, 2).map(v => (
            <a key={v.id} href={interviewHref(v.id)} className="flex flex-col gap-2.5 border-t pt-4 text-foreground no-underline">
              <span className="flex justify-between gap-3"><span className="line-clamp-2 min-w-0 text-[17px] font-bold" title={v.title || undefined}>{v.title || '面试经历'}</span><span className="shrink-0 font-mono text-xs whitespace-nowrap text-muted-foreground">{v.date}</span></span>
              <span className="flex flex-wrap gap-2">{interviewTags(v.questions, 2).map(t => <span key={t} className="rounded-lg bg-chip-career px-2.5 py-0.5 text-[13px]">{t}</span>)}</span>
            </a>
          )) : <p className="border-t pt-4 text-sm text-muted-foreground">还没有公开的面经。</p>}
        </Loaded>
      </div>}
      {sections.reports && <div className="flex flex-col gap-3.5 rounded-[22px] bg-secondary p-7">
        <div className="flex items-center gap-3"><Mascot mood="celebrate" size={56} /><div className="flex flex-col"><span className="text-xs text-muted-foreground">最新周报</span><h2 className="font-heading text-2xl">{report ? reportHeading(report).split(' · ').map((part, i) => <Fragment key={i}>{i > 0 && ' · '}<span className="whitespace-nowrap">{part}</span></Fragment>) : '周报'}</h2></div></div>
        <Loaded res={weekly} skeleton={1}>
          {report ? <>
            <p className="line-clamp-4 text-[15px] leading-7 text-muted-foreground">{report.digest?.overview != null ? publicText(report.digest.overview) : excerpt(report.content, 120)}</p>
            {report.digest && <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[15px]">{report.digest.items.slice(0, 3).map(i => <li key={i.sourceId}>{publicText(i.title)}</li>)}</ol>}
            <a href={reportHref(report.id, report.publicId)} className="text-[15px] font-bold text-link">读完整周报 →</a>
          </> : <p className="text-sm text-muted-foreground">第一期周报还在路上。</p>}
        </Loaded>
      </div>}
    </section>
  )
}

function StatsRow({ cells, note }: { cells: (readonly [string, number])[]; note?: string }) {
  return (
    <section aria-label="数据" className="flex flex-col gap-3">
      <div className="grid border-y border-t-[1.5px] border-t-foreground" style={grid(220)}>
        {cells.filter(([, value], i) => i === 0 || value > 0).map(([label, value]) => (
          <div key={label} className="flex flex-col gap-2 py-6"><span className="text-sm text-muted-foreground">{label}</span><span className="font-heading text-[34px] tabular-nums">{value.toLocaleString()}</span></div>
        ))}
      </div>
      {note && <span className="text-sm text-muted-foreground">{note}</span>}
    </section>
  )
}

/** 如何加入 (#223): points at the about page, and at its join section once the maintainer filled it in. */
function JoinCard({ joinable = false }: { joinable?: boolean }) {
  return (
    <section className="flex flex-wrap items-center gap-x-8 gap-y-6 rounded-[28px] bg-filo-ink px-11 py-9 text-[#fbf7ef]">
      <Mascot mood="celebrate" size={120} />
      <div className="flex flex-[1_1_360px] flex-col gap-2"><span className="font-heading text-[28px]">这些问题都来自一个做 agent 的 QQ 群</span><span className="text-base text-[#d9dcf0]">{joinable ? '怎么加入、内容怎么来的、隐私怎么处理，都写在“关于”里。' : '内容怎么来的、隐私怎么处理，都写在“关于”里。'}</span></div>
      <a href={joinable ? '/about#join' : '/about'} className="press flex h-13 items-center rounded-2xl bg-filo-cream px-6.5 text-base font-bold text-filo-ink no-underline">{joinable ? '如何加入' : '关于夹夹'}</a>
    </section>
  )
}
