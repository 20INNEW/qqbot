import { useEffect } from 'react'
import { ArrowRight, Home, MessageCircleQuestion } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Mascot } from '@/components/site/Mascot'
import { useResource } from '@/use-resource'
import { hasItems } from '@/api'
import type { PageData, PublicEntry } from '@/types'
import { entryHref } from './route'
import { SearchBox } from './SearchBox'
import { useAgent } from './use-agent'
import { searchAskHref } from './search-ask'
import { agentEntryEvent, report } from './analytics'
import { usageAdmin } from './is-admin'
import { NOT_FOUND_NOTE, NOT_FOUND_TITLE, WITHDRAWN_NOTE, WITHDRAWN_TITLE, notFoundEvent, pathKeywords, popularLinks } from './not-found'

/** The one 404 page (#1361): every address that finds nothing, and every page whose data does not exist,
 * ends here. `withdrawn` is for content known to have been taken down; it says so and shows nothing of it.
 * It carries no content of its own, so a crawler gets nothing to index (noindex, see gateway/worker/index.js). */
export function NotFoundPage({ withdrawn = false }: { withdrawn?: boolean }) {
  const agent = useAgent()
  const keywords = pathKeywords(location.pathname)
  const popular = useResource<PageData<PublicEntry>>('/api/public/entries?page=1&pageSize=4', { publicOnly: true, validate: hasItems })
  const links = popularLinks(popular.data?.items)
  useEffect(() => {
    // The tab is not indexable even if a crawler runs the app; the Worker also sends the header.
    const meta = document.createElement('meta')
    meta.name = 'robots'; meta.content = 'noindex'
    document.head.append(meta)
    document.title = `找不到页面 · 夹夹`
    report(notFoundEvent(location.pathname, document.referrer, usageAdmin()))
    return () => meta.remove()
  }, [])
  const ask = agent?.available
    ? <Button size="lg" className="h-11 rounded-xl px-5 text-[15px] font-bold" onClick={() => { report(agentEntryEvent('页面', agent.isAdmin)); agent.ask(keywords) }}><MessageCircleQuestion />问问夹夹</Button>
    : <Button size="lg" className="h-11 rounded-xl px-5 text-[15px] font-bold" asChild><a href={keywords ? searchAskHref(keywords) : '/search'}><MessageCircleQuestion />问问夹夹</a></Button>
  return (
    <section data-not-found={withdrawn ? 'withdrawn' : 'missing'} className="mx-auto flex w-full max-w-170 flex-col items-center gap-6 py-6 text-center">
      <Mascot mood={withdrawn ? 'shy' : 'puzzled'} size={128} />
      <div className="flex flex-col gap-2">
        <h1 className="font-heading text-[28px] leading-snug text-foreground max-sm:text-2xl">{withdrawn ? WITHDRAWN_TITLE : NOT_FOUND_TITLE}</h1>
        <p className="text-[15px] leading-7 text-muted-foreground">{withdrawn ? WITHDRAWN_NOTE : NOT_FOUND_NOTE}</p>
      </div>
      <div className="w-full text-left"><SearchBox autoFocus={false} /></div>
      <div className="flex w-full flex-wrap items-center justify-center gap-3">
        {ask}
        <Button size="lg" variant="outline" className="h-11 rounded-xl px-5 text-[15px] font-bold" asChild><a href="/"><Home />回首页</a></Button>
      </div>
      {links.length > 0 && (
        <nav aria-label="热门答案" className="flex w-full flex-col gap-2 border-t pt-6 text-left">
          <h2 className="text-sm font-bold text-muted-foreground">看看大家在读什么</h2>
          <ul className="flex flex-col">
            {links.map(item => (
              <li key={item.id}><a href={entryHref(item.id, item.path)} className="flex min-h-11 items-center justify-between gap-3 rounded-xl px-3 py-2 text-[15px] text-foreground no-underline hover:bg-muted"><span className="min-w-0 [overflow-wrap:anywhere]">{item.title}</span><ArrowRight className="size-4 shrink-0 text-muted-foreground" /></a></li>
            ))}
          </ul>
        </nav>
      )}
    </section>
  )
}
