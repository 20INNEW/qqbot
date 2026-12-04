import { useEffect, useState, type ReactNode } from 'react'
import { StateView } from '@/components/site/StateView'
import { Highlight } from '@/components/site/SafeText'
import { StaleBadge, TypeChip } from '@/components/site/EntryCard'
import { isObject } from '@/api'
import { useResource } from '@/use-resource'
import { ENTRY_TYPE_LABEL, ENTRY_TYPE_ORDER, typeLabel } from '@/site-presets'
import type { Conversation, InterviewResults, PublicEntry } from '@/types'
import { entryHref, interviewHref, qaHref, topicHref } from './route'
import { SearchBox } from './SearchBox'
import { asOfLabel, topicPlace } from './entries'
import { excerpt } from './present'
import { Loaded, Pager } from './ui'
import { useAccount } from './use-account'
import { useAgent } from './use-agent'
import { claimSearch, report } from './analytics'
import { SearchAsk } from './SearchAsk'
import { searchAskSources } from './search-ask'
import { SearchLimited, useSearchLimit } from './search-limit'
import { SEARCH_PREVIEW, interviewResultSource, interviewResultSummary, interviewResultTitle, qaResultSource, searchGroupMore, searchIsEmpty, showSearchTypeFilter, visibleSearchGroups, type SearchGroup, type SearchTotals } from './search-groups'

const PAGE_SIZE = 20
const MAX_Q = 120
const GROUP_LABEL: Record<SearchGroup, string> = { entries: '答案', qa: '原始讨论', interviews: '面经' }

type Page<T> = { items: T[]; total: number }
type Counted<T> = { data?: Page<T>; loading: boolean; pending?: boolean; error?: unknown }
type Section<T> = Page<T> | { error: string }
/** The three sections. The origin still sends a `knowledge` one until the tunnel is gone; it is ignored (#905, #906). */
type PublicSearch = {
  entries: Section<PublicEntry>
  qa: Section<Conversation>
  interviews: Section<InterviewResults['items'][number]>
}

function isSection(value: unknown): boolean {
  if (!isObject<Record<string, unknown>>(value)) return false
  if (typeof value.error === 'string' && !Array.isArray(value.items)) return true
  return Array.isArray(value.items) && typeof value.total === 'number'
}

/** One search response: the three shown sections, each either a page or a single static error. */
export function isPublicSearch(value: unknown): value is PublicSearch {
  if (!isObject<Record<string, unknown>>(value)) return false
  return (['entries', 'qa', 'interviews'] as const).every(key => isSection(value[key]))
}

function groupState<T>(section: Section<T> | undefined, loading: boolean, requestError: unknown): Counted<T> {
  if (requestError) return { loading: false, error: requestError }
  if (loading || !section) return { loading: true }
  if ('error' in section && !('items' in section)) return { loading: false, error: section.error }
  return { loading: false, data: section as Page<T> }
}

/** Unknown while the request is in flight. A kept previous page still has a total. */
function settledTotal(res: Counted<unknown>): number | null {
  if (!res.data || res.loading) return null
  return res.data.total
}

/** `null` once this type has failed or timed out. `undefined` while it is still in flight. */
function reportedCount(res: Counted<unknown>): number | null | undefined {
  if (res.loading) return undefined
  if (res.data) return res.data.total
  if (res.error) return null
  return undefined
}

/** Search entries, Q&A and interview questions with one query (#563, #567). 精华 is not shown (#905).
 * A group with no hits is omitted. The empty state appears only when all three are zero. */
export function SearchPage() {
  const params = new URLSearchParams(location.search)
  const q = (params.get('q') ?? '').trim().slice(0, MAX_Q)
  // `?ask=1` (#731): the reader chose 「让夹夹回答」 in the palette, so the answer starts even with results.
  const forceAsk = params.get('ask') === '1'
  const [type, setType] = useState(''), [page, setPage] = useState(1)
  const search = useResource<PublicSearch>(q ? `/api/public/search?${new URLSearchParams({ q, page: String(page), pageSize: String(PAGE_SIZE), ...(type && { type }) })}` : null, { publicOnly: true, keep: true, validate: isPublicSearch })
  const limited = useSearchLimit(search, 'search', q)
  const entries = groupState(search.data?.entries, search.loading, limited ? undefined : search.error)
  const qa = groupState(search.data?.qa, search.loading, limited ? undefined : search.error)
  const interviews = groupState(search.data?.interviews, search.loading, limited ? undefined : search.error)
  const places = [...new Map((entries.data?.items ?? []).filter(e => e.topic).map(e => [`${e.topic!.id}:${e.step}`, e])).values()].slice(0, 4)
  const account = useAccount(), isAdmin = account.me?.isAdmin
  const canAsk = !!useAgent()?.available
  const totals: SearchTotals = {
    entries: settledTotal(entries),
    qa: settledTotal(qa),
    interviews: settledTotal(interviews),
  }
  const groups = visibleSearchGroups(totals)
  const entriesShown = groups.includes('entries')
  // 类型筛选只对条目有用。见 search-groups.ts。
  const typeFilter = showSearchTypeFilter(totals.entries, type !== '')
  const empty = searchIsEmpty(totals)
  const failed = [entries, qa, interviews].filter(res => res.error && !res.data)
  const waiting = !empty && groups.length === 0 && failed.length === 0
  const reported = { entries: reportedCount(entries), qa: reportedCount(qa), interviews: reportedCount(interviews) }
  useEffect(() => {
    if (account.loading || !q) return
    if ([reported.entries, reported.qa, reported.interviews].some(n => n === undefined)) return
    // 精华 is not shown (#905), so it is not part of `results`; `null` is the documented "not counted".
    report(claimSearch('search', q, { entries: reported.entries ?? null, qa: reported.qa ?? null, knowledge: null, interviews: reported.interviews ?? null }, isAdmin))
  }, [q, reported.entries, reported.qa, reported.interviews, account.loading, isAdmin])
  const login = `/login?${new URLSearchParams({ next: `/search?${new URLSearchParams({ q })}` })}`
  return (
    <div className="flex flex-col gap-7">
      <h1 className="sr-only">搜索</h1>
      <SearchBox initial={q} autoFocus={!q} />
      {!q ? <StateView kind="no-results" title="想找什么？" description="答案、原始讨论和面经都能搜。中文两个字以上效果更好。" /> : limited ? <SearchLimited /> : <>
        <div className="flex flex-wrap gap-10">
          <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-8">
            {failed.length > 0 && (
              <StateView kind="unavailable" description="有一部分结果没有加载出来。" action={<button type="button" className="text-sm font-bold text-link" onClick={() => search.retry()}>重试</button>} />
            )}
            {waiting && <Loaded res={{ loading: true, retry: () => {} }} skeleton={3}>{null}</Loaded>}
            {empty && <StateView kind="no-results" title={`没找到「${excerpt(q, 20)}」`} description={<>
              {/* 两句各成一块。390 宽时整句换行，避免最后一个「试」单独掉到下一行。 */}
              <span className="inline-block">答案、原始讨论和面经里都没有。</span>{' '}
              <span className="inline-block">{canAsk ? '下面让夹夹直接回答，也可以换个说法再搜。' : '换个说法试试。'}</span>
            </>} />}
            {entriesShown && entries.data && (
              <section className="flex flex-col">
                <h2 className="mb-1 text-[15px] font-bold text-muted-foreground">{GROUP_LABEL.entries}</h2>
                {entries.data.items.map(e => (
                  <HitRow key={e.id} href={entryHref(e.id, e.path)}
                    chip={<TypeChip type={e.type} label={typeLabel(e.type)} />}
                    meta={<>
                      {e.topic && <span className="text-[13px] text-muted-foreground">专题 · {e.topic.name}</span>}
                      <span className="font-mono text-xs text-muted-foreground">截至 {asOfLabel(e.asOf)}</span>
                      {e.mayExpire && <StaleBadge />}
                    </>}
                    title={<Highlight q={q}>{e.title}</Highlight>}
                    body={<Highlight q={q}>{excerpt(e.conclusion, 140)}</Highlight>}
                  />
                ))}
                {entries.data.total > PAGE_SIZE && <Pager page={page} total={entries.data.total} size={PAGE_SIZE} onPage={setPage} unit="条答案" />}
              </section>
            )}
            {groups.includes('qa') && qa.data && (
              <ResultGroup label={GROUP_LABEL.qa} more={searchGroupMore('qa', q, qa.data.total, qa.data.items.length)}>
                {qa.data.items.filter(c => c.kind === 'qa').map(c => c.kind === 'qa' && (
                  <HitRow key={c.id} href={qaHref(c.id, c.path)}
                    chip={<TypeChip type="qa" label="原始讨论" />}
                    meta={<span className="text-[13px] text-muted-foreground">{qaResultSource(c)}</span>}
                    title={c.listSubtitle ? (
                      <span className="flex flex-col gap-1">
                        <Highlight q={q}>{excerpt(c.question.text, 80)}</Highlight>
                        <span className="text-[15px] font-normal leading-6 text-muted-foreground">{c.listSubtitle}</span>
                      </span>
                    ) : <Highlight q={q}>{excerpt(c.question.text, 80)}</Highlight>}
                    body={<Highlight q={q}>{excerpt(c.answer.text, 140)}</Highlight>}
                  />
                ))}
              </ResultGroup>
            )}
            {groups.includes('interviews') && interviews.data && (
              <ResultGroup label={GROUP_LABEL.interviews} more={searchGroupMore('interviews', q, interviews.data.total, Math.min(interviews.data.items.length, SEARCH_PREVIEW))}>
                {interviews.data.items.slice(0, SEARCH_PREVIEW).map(v => (
                  <HitRow key={v.id} href={interviewHref(v.id)}
                    chip={<TypeChip type="interview" label="面经" />}
                    meta={<span className="text-[13px] text-muted-foreground">{interviewResultSource(v)}</span>}
                    title={<Highlight q={q}>{interviewResultTitle(v)}</Highlight>}
                    body={<Highlight q={q}>{excerpt(interviewResultSummary(v, q), 140)}</Highlight>}
                  />
                ))}
              </ResultGroup>
            )}
            {/* #731: the lower half. Settled means every group has answered or failed. */}
            <SearchAsk key={q} q={q} loginHref={login} forced={forceAsk} empty={empty}
              settled={[reported.entries, reported.qa, reported.interviews].every(n => n !== undefined)}
              sources={searchAskSources(entries.data?.items ?? [], qa.data?.items ?? [])} />
          </div>
          {(!!places.length || typeFilter) && <aside className="flex flex-[1_1_300px] flex-col gap-5">
            {!!places.length && (
              <section className="flex flex-col gap-3 rounded-[20px] border bg-card p-5.5">
                <h2 className="text-base font-bold">在专题里</h2>
                {places.map(e => {
                  const place = topicPlace(e)
                  return (
                    <a key={`${e.topic!.id}:${e.step}`} href={topicHref(e.topic!.id)} className="flex flex-col gap-1 rounded-[14px] bg-sky-soft p-3.5 text-foreground no-underline">
                      {place.note && <span className="text-[13px] text-muted-foreground">{place.note}</span>}
                      <span className="text-base font-bold">{place.title}</span>
                    </a>
                  )
                })}
              </section>
            )}
            {typeFilter && (
              <section className="flex flex-col gap-2.5 rounded-[20px] border bg-card p-5.5 max-sm:gap-0">
                <h2 className="mb-1 text-base font-bold">类型</h2>
                {[['', '全部'] as const, ...ENTRY_TYPE_ORDER.map(t => [t, ENTRY_TYPE_LABEL[t]] as const)].map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2.5 text-[15px] max-sm:min-h-11">
                    <input type="radio" name="search-type" checked={type === key} onChange={() => { setType(key); setPage(1) }} className="size-4.5 accent-primary" />{label}
                  </label>
                ))}
              </section>
            )}
          </aside>}
        </div>
      </>}
    </div>
  )
}

/** Same row as an entry hit: type chip, provenance, heading, one-line body. */
function HitRow({ href, chip, meta, title, body }: { href: string; chip: ReactNode; meta: ReactNode; title: ReactNode; body: ReactNode }) {
  return (
    <a href={href} className="flex flex-col gap-2 border-b py-5 text-foreground no-underline">
      <span className="flex flex-wrap items-center gap-2.5">{chip}{meta}</span>
      <span className="font-heading text-[22px] leading-snug">{title}</span>
      <span className="text-[15px] leading-7 text-muted-foreground">{body}</span>
    </a>
  )
}

function ResultGroup({ label, more, children }: { label: string; more: string | null; children: ReactNode }) {
  return (
    <section className="flex flex-col">
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <h2 className="text-[15px] font-bold text-muted-foreground">{label}</h2>
        {more && <a href={more} className="text-sm font-bold text-link">查看全部{label}</a>}
      </div>
      {children}
    </section>
  )
}
