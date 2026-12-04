import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Folder, FolderOpen, Search, Star, X } from 'lucide-react'
import { StateView } from '@/components/site/StateView'
import { EntryCard, TypeChip } from '@/components/site/EntryCard'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import { ENTRY_TYPE_LABEL, ENTRY_TYPE_ORDER, dotClass, typeLabel } from '@/site-presets'
import type { PageData, PublicEntry, TopicDetail, TopicList } from '@/types'
import { asOfLabel, entryCard, pickWeeks, stepNo } from './entries'
import { excerpt } from './present'
import { LIBRARY_SEARCH_MAX, entriesListQuery, entryHref, libraryFilters, libraryHref, librarySearchText, type LibraryFilters } from './route'
import { navigate, useLocationKey } from './router'
import { Loaded, PageHead, Pager } from './ui'
import { folderChips } from './topic-page'
import { SearchLimited, useSearchLimit } from './search-limit'
import { useAccount } from './use-account'
import { AskChips } from './AgentPanel'
import { useAgentPage } from './use-agent'

const PAGE_SIZE = 24

/** 知识库: every entry the reader can see, in one place (#223). Topics are folders to narrow it down;
 * a topic with steps is read in order. 精选 is only a mark on an entry: visitors see nothing else, so
 * the mark shows for signed-in readers. Filters, including `q`, live in the URL (#595), and old
 * /picks links land here. /topics is the visitor topic page. */
export function LibraryPage() {
  useLocationKey()
  const filters = libraryFilters(location.pathname, location.search)
  const [page, setPage] = useState(1)
  const [draft, setDraft] = useState(filters.q)
  const applied = useRef(filters.q)
  if (applied.current !== filters.q) { applied.current = filters.q; setDraft(filters.q) }
  const set = (next: Partial<LibraryFilters>) => { setPage(1); navigate(libraryHref({ ...filters, ...next }), { scroll: false }) }
  // Replace, so typing does not leave one history entry per letter. The address still matches the list.
  const commit = (value: string) => {
    const shown = [...value].slice(0, LIBRARY_SEARCH_MAX).join('')
    const q = librarySearchText(shown)
    setDraft(shown)
    if (q === applied.current) return
    applied.current = q
    setPage(1)
    navigate(libraryHref({ ...filters, q }), { replace: true, scroll: false })
  }
  const commitRef = useRef(commit)
  commitRef.current = commit
  useEffect(() => { if (location.pathname !== '/entries') navigate(libraryHref(filters), { replace: true, scroll: false }) })
  useEffect(() => {
    const input = document.getElementById('lib-q') as HTMLInputElement | null
    if (!input) return
    const onSearch = () => { if (!librarySearchText(input.value)) commitRef.current('') }
    input.addEventListener('search', onSearch)
    return () => input.removeEventListener('search', onSearch)
  }, [])

  const topics = useResource<TopicList>('/api/public/topics', { publicOnly: true, validate: hasItems })
  const topic = topics.data?.items.find(t => t.id === filters.topic)
  // A search uses the same list API in either storage mode. A stepped topic without `q` stays a folder.
  const stepped = !!topic?.steps.length && !filters.q
  const query = entriesListQuery(filters, page, PAGE_SIZE)
  const list = useResource<PageData<PublicEntry>>(stepped ? null : `/api/public/entries?${query}`, { publicOnly: true, validate: hasItems, keep: true })
  const limited = useSearchLimit(list, 'picks', filters.q)
  // `topicCounts` is this search across every folder. Absent `q` keeps the catalog total.
  const hitCounts = filters.q ? list.data?.topicCounts : undefined
  const folders = folderChips(topics.data, hitCounts, filters.topic)
  const folderCount = (item: { id: string; entryCount: number }) => hitCounts ? hitCounts[item.id] ?? 0 : item.entryCount
  const marked = useAccount().state === 'in'
  const context = topic ? { kind: 'topic' as const, id: topic.id, title: topic.name } : null
  useAgentPage(context)

  return (
    <div className="flex flex-col gap-8">
      <PageHead title="答案" description="群里问过的问题，夹夹整理成答案：先给结论，再列要点，原始讨论都留着，随时能回去核对。" aside={list.data && !stepped && <span className="font-mono text-[13px] text-muted-foreground">{filters.type || filters.topic || filters.q ? '筛出' : '共'} {list.data.total.toLocaleString()} 条答案</span>} />
      <a href="/discussions" className="hit-area self-start text-sm text-link">浏览原始讨论 →</a>
      <div className="flex flex-col gap-4 border-y py-5">
        {/* A stylesheet rewrite drops the prefixed appearance, and Chrome paints its own clear button. */}
        <style>{`#lib-q::-webkit-search-cancel-button,#lib-q::-webkit-search-decoration,#lib-q::-webkit-search-results-button,#lib-q::-webkit-search-results-decoration{-webkit-appearance:none;display:none}#lib-q::-moz-search-clear-button,#lib-q::-ms-clear,#lib-q::-ms-reveal{display:none}`}</style>
        <form role="search" className="flex h-11 max-w-xl items-center gap-2 rounded-xl border bg-card px-3" onSubmit={e => { e.preventDefault(); commit(draft.trim()) }}>
          <label htmlFor="lib-q" className="sr-only">在答案里搜索</label>
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input id="lib-q" type="search" maxLength={LIBRARY_SEARCH_MAX} value={draft} onChange={e => commit(e.target.value)} onBlur={() => setDraft(applied.current)} placeholder="在答案里搜索" className="min-w-0 flex-1 bg-transparent text-[15px] outline-none pointer-coarse:text-base" />
          {draft && <button type="button" aria-label="清空" onMouseDown={e => e.preventDefault()} onClick={() => commit('')} className="flex size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"><X className="size-3.5" /></button>}
        </form>
        {!!folders.length && (
          <div role="group" aria-label="按专题看" className="flex flex-wrap gap-2.5">
            <Folderish active={!filters.topic} onClick={() => set({ topic: '' })} icon={<FolderOpen className="size-4" />} label="全部" />
            {folders.map(t => <Folderish key={t.id} active={filters.topic === t.id} onClick={() => set({ topic: t.id })} icon={filters.topic === t.id ? <FolderOpen className="size-4" /> : <Folder className="size-4" />} label={t.name} count={t.count} />)}
          </div>
        )}
        <div role="group" aria-label="按类型筛选" className="flex flex-wrap gap-2">
          {[['', '全部类型'] as const, ...ENTRY_TYPE_ORDER.map(t => [t, ENTRY_TYPE_LABEL[t]] as const)].map(([key, label]) => (
            <button key={key} type="button" aria-pressed={filters.type === key} onClick={() => set({ type: key })} className={`flex h-8.5 items-center gap-2 rounded-full border px-3 text-[13px] ${filters.type === key ? 'border-primary bg-primary text-primary-foreground' : 'bg-card text-foreground hover:border-foreground/30'}`}>{key && <span aria-hidden className={`size-2 rounded-full ${dotClass(key)}`} />}{label}</button>
          ))}
        </div>
      </div>

      {topic && (
        <section className="flex flex-wrap items-baseline gap-x-5 gap-y-2 rounded-[22px] bg-sky-soft px-7 py-5.5">
          <h2 className="font-heading text-[28px] leading-tight">{topic.name}</h2>
          <span className="font-mono text-[13px] text-muted-foreground">{topic.steps.length ? `${topic.steps.length} 步 · ` : ''}{folderCount(topic)} 条答案</span>
          {topic.intro && <p className="w-full text-[15px] leading-relaxed text-muted-foreground">{topic.intro}</p>}
          {context && <AskChips context={context} className="mt-1.5 w-full" />}
        </section>
      )}

      {stepped ? <Steps id={topic.id} type={filters.type} marked={marked} /> : (
        limited ? <SearchLimited /> : <Loaded res={list}>
          {list.data?.items.length ? pickWeeks(list.data.items).map(week => (
            <section key={week.key} className="flex flex-col gap-5">
              <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
                <h2 className="font-heading text-[24px]">{week.name}</h2>
                <span className="font-mono text-[13px] text-muted-foreground">{week.range}</span>
              </div>
              <div className="grid gap-5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(320px, 100%), 1fr))' }}>
                {week.items.map(e => <EntryCard key={e.id} entry={entryCard(e)} featured={marked && e.featured} />)}
              </div>
            </section>
          )) : <Empty filtered={!!(filters.type || filters.topic || filters.q)} q={filters.q} />}
          {list.data && list.data.total > PAGE_SIZE && <Pager page={page} total={list.data.total} size={PAGE_SIZE} onPage={setPage} unit="条答案" />}
        </Loaded>
      )}
    </div>
  )
}

function Folderish({ active, onClick, icon, label, count }: { active: boolean; onClick: () => void; icon: ReactNode; label: string; count?: number }) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick} className={`flex h-10.5 items-center gap-2 rounded-[12px_12px_12px_4px] border px-4 text-[15px] ${active ? 'border-filo-sky bg-sky-soft font-bold text-foreground' : 'bg-card text-foreground hover:border-foreground/30'}`}>
      {icon}{label}{count !== undefined && <span className="font-mono text-xs text-muted-foreground">{count}</span>}
    </button>
  )
}

const Empty = ({ filtered, q }: { filtered: boolean; q: string }) => <StateView kind="no-results" title={q ? `没找到「${excerpt(q, 20)}」相关的答案` : filtered ? '这个筛选下还没有答案' : '答案还在整理中'} description={q ? '换个说法试试。' : filtered ? '换个专题或类型试试。' : '答案要经过管理员审核才会出现在这里。'} />

/** A topic with steps reads in order: each step is a sub-folder, its entries the files inside. */
function Steps({ id, type, marked }: { id: string; type: string; marked: boolean }) {
  const res = useResource<{ items: TopicDetail[] }>(`/api/public/topics?${new URLSearchParams({ id })}`, { publicOnly: true, validate: hasItems })
  const topic = res.data?.items[0]
  const keep = (entries: PublicEntry[]) => entries.filter(e => !type || e.type === type)
  const groups = topic ? [...topic.steps.map(s => ({ key: String(s.index), name: `${stepNo(s.index)} ${s.name}`, entries: keep(s.entries) })), { key: 'rest', name: '其他', entries: keep(topic.unstepped) }].filter(g => g.entries.length || g.key !== 'rest') : []
  return (
    <Loaded res={res} skeleton={2}>
      {groups.some(g => g.entries.length) ? (
        <div className="grid items-start gap-6" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(520px, 100%), 1fr))' }}>
          {groups.map(g => (
            <section key={g.key} className="flex flex-col rounded-[22px] border bg-card p-7">
              <h2 className="mb-2 flex items-center gap-2.5 text-lg font-bold"><Folder className="size-5 text-muted-foreground" />{g.name}</h2>
              {g.entries.length ? g.entries.map(e => (
                <a key={e.id} href={entryHref(e.id, e.path)} className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1.5 border-t py-3.5 text-foreground no-underline">
                  <TypeChip type={e.type} label={typeLabel(e.type)} />
                  <span className="flex min-w-0 flex-[1_1_300px] flex-col gap-1">
                    <span className="flex items-center gap-1.5 text-base leading-normal font-bold">{e.title}{marked && e.featured && <Star aria-label="推荐" className="size-3.5 shrink-0 fill-filo-dot text-filo-dot" />}</span>
                    <span className="text-sm leading-relaxed text-muted-foreground">{excerpt(e.conclusion, 60)}</span>
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">{asOfLabel(e.asOf)}</span>
                </a>
              )) : <p className="border-t pt-3.5 text-sm text-muted-foreground">这一步还没有答案</p>}
            </section>
          ))}
        </div>
      ) : <Empty filtered={!!type} q="" />}
    </Loaded>
  )
}
