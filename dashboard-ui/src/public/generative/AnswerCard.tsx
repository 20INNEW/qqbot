import { ArrowUpRight, MessagesSquare } from 'lucide-react'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import type { Conversation, PageData } from '@/types'
import { ToolCard, ToolCardEmpty, ToolCardError, ToolCardLoading } from './ToolCardFrame'
import { answerCardState, answerCardUrl } from './answer-card'

/** 答案卡片 (#1394): the question, the start of 夹夹's answer, and a real link to the Q&A page.
 * `publicOnly` stays off on purpose: that switch serves the page cache, and a withdrawn Q&A must be gone on the next read
 * (`no-store` for the browser cache too). useResource reads again when the tab is shown. */
export default function AnswerCard({ qaId }: { qaId: string }) {
  const res = useResource<PageData<Conversation>>(answerCardUrl(qaId), { validate: hasItems, cache: 'no-store' })
  const state = answerCardState(qaId, res)
  const generic = '答案卡片'
  if (state.kind === 'loading') return <ToolCardLoading label={generic} />
  if (state.kind === 'error') return <ToolCardError label={generic} onRetry={res.retry} />
  if (state.kind === 'empty') return <ToolCardEmpty label={generic} text="这条问答暂时看不到了，可能已经撤回或不再公开。" />
  const c = state.card
  return (
    <ToolCard label={`答案：${c.title}`}>
      <div className="flex items-start gap-2 font-bold"><MessagesSquare className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{c.title}</span></div>
      {c.summary && <p className="line-clamp-4 text-muted-foreground [overflow-wrap:anywhere]">{c.summary}</p>}
      <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{c.date}{c.topic ? ` · ${c.topic}` : ''}</span>
        <a href={c.href} aria-label={`查看完整问答：${c.title}`} className="inline-flex items-center gap-0.5 font-bold text-link no-underline hover:underline focus-visible:outline-2 focus-visible:outline-ring">查看完整问答<ArrowUpRight className="size-3.5" aria-hidden /></a>
      </span>
    </ToolCard>
  )
}
