import { StateView } from '@/components/site/StateView'
import { EntryCard } from '@/components/site/EntryCard'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import type { PageData, PublicEntry } from '@/types'
import { entryCard } from './entries'
import { Loaded, PageHead } from './ui'

/** The entries list has no `featured` filter (src/entries/public.ts), so one page of up to 50 answers
 * is read and the 推荐 ones kept; the rest of the catalog is one link away. */
export const PICKS_QUERY = '/api/public/entries?page=1&pageSize=50'
export const featuredOnly = <T extends { featured: boolean }>(items: readonly T[]): T[] => items.filter(e => e.featured)

/** 推荐 (#905): the featured answers, at /topics?filter=picks. The Worker 301s /knowledge here (#906). This replaces the
 * 精华 list of #533; 精华 left the visitor site. */
export function PicksPage() {
  const res = useResource<PageData<PublicEntry>>(PICKS_QUERY, { publicOnly: true, validate: hasItems })
  const items = featuredOnly(res.data?.items ?? [])
  return (
    <div className="flex flex-col gap-6">
      <PageHead title="推荐" description="管理员挑出来的答案，先看这些。每一条都能回到原始讨论。" aside={<a href="/entries" className="text-sm font-bold text-link">看全部答案</a>} />
      <Loaded res={res}>
        {items.length ? (
          <div className="grid gap-5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(320px, 100%), 1fr))' }}>
            {items.map(e => <EntryCard key={e.id} entry={entryCard(e)} />)}
          </div>
        ) : <StateView kind="no-results" title="还没有推荐的答案" description="管理员推荐之后会出现在这里。" action={<a href="/entries" className="text-link">看全部答案</a>} />}
      </Loaded>
    </div>
  )
}
