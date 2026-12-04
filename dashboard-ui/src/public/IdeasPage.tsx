import { useEffect, useState } from 'react'
import { StateView } from '@/components/site/StateView'
import { api, hasItems, toApiError } from '@/api'
import { Button } from '@/components/ui/button'
import { useResource } from '@/use-resource'
import type { PageData } from '@/types'
import { Loaded, PageHead } from './ui'
import { ANONYMOUS, IDEAS_EMPTY, IDEAS_PATH, ideasPageUrl, mergeById, visibleIdeas, type IdeaItem } from './ideas'

/** 群友点子墙 (#1283) at /ideas: ideas an admin reviewed and published, newest first. Always signed 「群友」, with the date; nothing links back to a chat. */
export function IdeasPage() {
  const res = useResource<PageData<IdeaItem>>(IDEAS_PATH, { publicOnly: true, validate: hasItems })
  // 翻页：第一页来自 useResource，「看更多」的页自己取、接在后面；游标是上一页给的 next。
  const [more, setMore] = useState<{ items: IdeaItem[]; next?: unknown } | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState('')
  const ideas = mergeById(visibleIdeas(res.data?.items), visibleIdeas(more?.items))
  const nextUrl = ideasPageUrl(IDEAS_PATH, more ? more.next : (res.data as { next?: unknown } | undefined)?.next)
  const loadMore = async () => {
    if (!nextUrl) return
    setLoadingMore(true); setMoreError('')
    try {
      const page = await api<PageData<IdeaItem> & { next?: unknown }>(nextUrl, undefined, undefined, true, { validate: hasItems })
      setMore(prev => ({ items: [...(prev?.items ?? []), ...page.items], next: page.next }))
    } catch (e) { setMoreError(toApiError(e).message) } finally { setLoadingMore(false) }
  }
  useEffect(() => { document.title = '点子墙 · 夹夹' }, [])
  return (
    <div className="flex flex-col gap-8">
      <PageHead title="点子墙" description="群友聊天时冒出来的「想搭一个 xx 的 agent」。只是收集，夹夹不评价；管理员看过之后才会出现在这里。" />
      <Loaded res={res}>
        {ideas.length ? (
          <ul className="grid max-w-5xl gap-4 sm:grid-cols-2" data-ideas-list>
            {ideas.map(idea => (
              <li key={idea.id} data-idea={idea.id} className="flex min-w-0 flex-col gap-3 rounded-xl border p-5">
                <p className="break-words text-base leading-7 [overflow-wrap:anywhere]">{idea.text}</p>
                <p className="mt-auto flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground"><span>{ANONYMOUS}</span>{idea.date && <time dateTime={idea.date} className="font-mono">{idea.date}</time>}</p>
              </li>
            ))}
          </ul>
        ) : <StateView kind="no-results" title={IDEAS_EMPTY} description="管理员审核通过的点子会出现在这里。" />}
      </Loaded>
      {nextUrl && <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" disabled={loadingMore} onClick={() => void loadMore()} data-ideas-more>{loadingMore ? '加载中…' : '看更多'}</Button>
        {moreError && <span role="alert" className="text-sm text-muted-foreground">没加载出来：{moreError}</span>}
      </div>}
    </div>
  )
}
