import { StateView } from '@/components/site/StateView'
import { TypeChip } from '@/components/site/EntryCard'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import { typeLabel } from '@/site-presets'
import type { PageData, PublicEntry, TopicDetail as TopicDetailData, TopicList as TopicListData, TopicSummary } from '@/types'
import { entriesListQuery, entryHref, libraryHref, topicPageHref } from './route'
import { navigate } from './router'
import { excerpt } from './present'
import { eventTypeLabel } from './analytics'
import { folderCount, topicPage, unclassifiedNote } from './topic-page'
import { topicItemTrack, topicOpenTrack } from './topic-analytics'
import { Loaded, PageHead, Pager } from './ui'
import { NotFoundPage } from './NotFoundPage'
import { asOfLabel } from './entries'

const PAGE_SIZE = 20
const TOPICS = '/api/public/topics'

/** Visitor folders (#532): a directory, then one folder with its child folders and the answers in it.
 * Only answers are listed (#905): raw Q&A and 精华 are reached from an
 * answer's sources, from search and from 夹夹's replies, never from a folder. */
export function TopicsPage({ id, sub }: { id: string; sub?: string }) {
  return id ? <TopicDetail id={id} sub={sub} /> : <TopicList />
}

function TopicList() {
  const res = useResource<TopicListData>(TOPICS, { publicOnly: true, validate: hasItems })
  const items = res.data?.items ?? []
  return (
    <div className="flex flex-col gap-6">
      <PageHead title="话题" description="答案按方向归进文件夹，有子目录的可以按步骤从头读到尾。每条答案都能回到原始讨论。" />
      <Loaded res={res} skeleton={3}>
        {items.length ? (
          <>
            <FolderDirectory items={items} />
            {unclassifiedNote(res.data?.unclassifiedCount) && <p className="text-sm text-muted-foreground">{unclassifiedNote(res.data?.unclassifiedCount)} <a href={libraryHref({ topic: 'unclassified', type: '' })} className="font-bold text-foreground">查看未归类的答案 →</a></p>}
          </>
        ) : <StateView kind="no-results" title="还没有话题" description="话题文件夹整理好之后会出现在这里。" />}
      </Loaded>
    </div>
  )
}

function countLine(topic: TopicSummary) {
  return [`${folderCount(topic)} 条答案`, topic.steps.length && `${topic.steps.length} 个子目录`].filter(Boolean).join(' · ')
}

function FolderDirectory({ items }: { items: TopicSummary[] }) {
  return (
    <>
      <ul className="flex flex-col divide-y overflow-hidden rounded-2xl border bg-card sm:hidden">
        {items.map(topic => (
          <li key={topic.id}>
            <a href={topicPageHref(topic.slug ?? topic.id)} {...topicOpenTrack(topic.slug ?? topic.id, 'topic_list')} className="flex flex-col gap-1 px-4 py-3.5 text-foreground no-underline">
              <span className="truncate font-bold">{topic.name}</span>
              <span className="font-mono text-xs text-muted-foreground">{countLine(topic)}</span>
            </a>
          </li>
        ))}
      </ul>
      <div className="hidden gap-5 sm:grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(280px, 100%), 1fr))' }}>
        {items.map(topic => (
          <a key={topic.id} href={topicPageHref(topic.slug ?? topic.id)} {...topicOpenTrack(topic.slug ?? topic.id, 'topic_list')} className="flex min-h-48 flex-col gap-3 rounded-[20px] border bg-card p-6 text-foreground no-underline hover:border-filo-sky">
            <span className="font-heading text-[22px] leading-snug">{topic.name}</span>
            {topic.intro && <span className="line-clamp-3 text-sm leading-6 text-muted-foreground">{topic.intro}</span>}
            <span className="mt-auto font-mono text-xs text-muted-foreground">{countLine(topic)}</span>
          </a>
        ))}
      </div>
    </>
  )
}

function pageHref(id: string, sub: string | undefined, page: number) {
  const path = topicPageHref(id, sub ?? '')
  return page > 1 ? `${path}?page=${page}` : path
}

const notFound = (_title?: string) => <NotFoundPage />

function TopicDetail({ id, sub }: { id: string; sub?: string }) {
  const page = topicPage(location.search)
  const topics = useResource<{ items: TopicSummary[] }>(TOPICS, { publicOnly: true, validate: hasItems })
  const topic = topics.data?.items.find(item => (item.slug ?? item.id) === id)
  // Child folders are the steps that have a slug (the catalog in the database, #531).
  const steps = (topic?.steps ?? []).filter((step): step is typeof step & { slug: string } => !!step.slug)
  const step = sub ? steps.find(item => item.slug === sub) : undefined
  // The folder lists its answers from the entries list. That list has no step filter, so a subfolder
  // reads the step's answers from the topic detail and pages them here.
  const list = useResource<PageData<PublicEntry>>(sub ? null : `/api/public/entries?${entriesListQuery({ topic: id, type: '', q: '' }, page, PAGE_SIZE)}`, { publicOnly: true, validate: hasItems, keep: true })
  const detail = useResource<{ items: TopicDetailData[] }>(step ? `/api/public/topics?${new URLSearchParams({ id })}` : null, { publicOnly: true, validate: hasItems, keep: true })
  const stepEntries = step ? detail.data?.items[0]?.steps.find(item => item.index === step.index)?.entries ?? [] : []
  const rows = sub ? stepEntries.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : list.data?.items ?? []
  const total = sub ? stepEntries.length : list.data?.total ?? 0
  const res = sub ? detail : list
  const go = (next: number) => navigate(pageHref(id, sub, next), { scroll: false })
  const missing = topics.data && (!topic || (sub && !step))
  if (missing) return notFound()
  return (
    <div className="flex flex-col gap-6">
      <Crumbs name={topic?.name} subName={step?.name} id={id} />
      <PageHead title={step?.name ?? topic?.name ?? '话题'} description={step ? topic?.name : topic?.intro} />
      {(
        <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
          <nav aria-label="子文件夹" className={`${steps.length ? 'flex' : 'hidden lg:flex'} gap-2 overflow-x-auto lg:w-56 lg:shrink-0 lg:flex-col lg:overflow-visible`}>
            <SubLink className="hidden lg:flex" href={topicPageHref(id)} track={topicOpenTrack(id, 'sub_nav')} current={!sub} label="全部" count={topic && folderCount(topic)} />
            {steps.map(item => <SubLink key={item.slug} href={topicPageHref(id, item.slug)} track={topicOpenTrack(id, 'sub_nav', item.slug)} current={sub === item.slug} label={item.name} count={item.count} />)}
          </nav>
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <Loaded res={topics.loading ? topics : res} skeleton={4} missing={notFound()}>
              {rows.length ? (
                <ul className="flex flex-col divide-y overflow-hidden rounded-[20px] border bg-card">
                  {rows.map((entry, i) => <EntryRow key={entry.id} entry={entry} topic={id} rank={i + 1} />)}
                </ul>
              ) : <StateView kind="no-results" title={sub ? '这一步还没有答案' : '这个话题里还没有答案'} description="群里的讨论整理成答案之后会出现在这里。" />}
            </Loaded>
            {total > PAGE_SIZE && <Pager page={page} total={total} size={PAGE_SIZE} unit="条答案" onPage={go} />}
          </div>
        </div>
      )}
    </div>
  )
}

function Crumbs({ name, subName, id }: { name?: string; subName?: string; id: string }) {
  return (
    <nav aria-label="面包屑" className="flex flex-wrap items-center gap-2.5 text-sm text-muted-foreground">
      <a href="/" className="hit-area text-link">首页</a>
      <span aria-hidden>›</span>
      <a href="/topics" className="hit-area text-link">话题</a>
      {name && <>
        <span aria-hidden>›</span>
        {subName ? <a href={topicPageHref(id)} {...topicOpenTrack(id, 'breadcrumb')} className="hit-area text-link">{name}</a> : <span className="text-foreground">{name}</span>}
      </>}
      {subName && <><span aria-hidden>›</span><span className="text-foreground">{subName}</span></>}
    </nav>
  )
}

function SubLink({ href, track, current, label, count, className = 'flex' }: { href: string; track: ReturnType<typeof topicOpenTrack>; current: boolean; label: string; count?: number; className?: string }) {
  return (
    <a href={href} {...track} aria-current={current || undefined} className={`${className} h-9 shrink-0 items-center justify-between gap-3 rounded-xl px-3 text-sm no-underline ${current ? 'bg-secondary font-bold text-foreground' : 'text-muted-foreground hover:bg-card hover:text-foreground'}`}>
      <span className="truncate">{label}</span>
      {count !== undefined && <span className="font-mono text-xs">{count}</span>}
    </a>
  )
}

/** One answer in a folder. The row opens the answer page; the event reports
 * the row as 「条目」 with the fixed type label, whatever the chip says. */
function EntryRow({ entry, topic, rank }: { entry: PublicEntry; topic: string; rank: number }) {
  const track = topicItemTrack({ topic, kind: '条目', isPick: entry.featured, rank, title: entry.title, category: eventTypeLabel(entry.type) })
  return (
    <li>
      <a href={entryHref(entry.id, entry.path)} {...track} className="flex flex-col gap-1.5 px-5 py-4 text-foreground no-underline hover:bg-secondary/60">
        <span className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <TypeChip type={entry.type} label={typeLabel(entry.type)} />
          <span className="font-mono">截至 {asOfLabel(entry.asOf)}</span>
        </span>
        <span className="text-[15px] leading-snug font-bold">{entry.title}</span>
        {entry.conclusion && <span className="line-clamp-2 text-sm leading-6 text-muted-foreground">{excerpt(entry.conclusion, 140)}</span>}
      </a>
    </li>
  )
}
