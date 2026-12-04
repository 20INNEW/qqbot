import { ArrowRight, FolderOpen } from 'lucide-react'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import type { PageData, PublicEntry, TopicSummary } from '@/types'
import { ToolCard, ToolCardEmpty, ToolCardError, ToolCardLoading } from './ToolCardFrame'
import { findTopic, TOPIC_CARD_ENTRIES, topicCardLabel, topicCardModel } from './topic-card'

/** 话题卡片: the topic's name, intro, its latest public answers and a link to /topics/<slug>.
 * The card reads by id through the public API itself, so a withdrawn topic or answer disappears
 * on the next read; it never trusts what the model wrote. */
export default function TopicCard({ topicId }: { topicId: string }) {
  // Not the page cache (publicOnly) and not the browser cache: a topic taken offline is gone on the next read, as on the answer card.
  const topics = useResource<{ items: TopicSummary[] }>('/api/public/topics', { validate: hasItems, cache: 'no-store' })
  const topic = topics.data ? findTopic(topics.data.items, topicId) : null
  const entries = useResource<PageData<PublicEntry>>(topic ? `/api/public/entries?${new URLSearchParams({ topic: topic.id, page: '1', pageSize: String(TOPIC_CARD_ENTRIES) })}` : null, { validate: hasItems, cache: 'no-store' })
  const generic = '话题卡片'
  if (topics.error) return <ToolCardError label={generic} onRetry={topics.retry} />
  if (!topics.data) return <ToolCardLoading label={generic} />
  if (!topic) return <ToolCardEmpty label={generic} text="这个话题不存在或已下线" />
  if (entries.error) return <ToolCardError label={generic} onRetry={entries.retry} />
  if (!entries.data) return <ToolCardLoading label={generic} />
  const m = topicCardModel(topic, entries.data.items)
  return (
    <ToolCard label={topicCardLabel(m)}>
      <div className="flex items-center gap-2 font-bold"><FolderOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 flex-1 break-words">{m.name}</span></div>
      {m.intro && <p className="text-muted-foreground">{m.intro}</p>}
      {m.entries.length === 0 ? <p className="text-muted-foreground">这个话题还没有公开答案</p> : (
        <ul className="space-y-1.5">
          {m.entries.map(e => (
            <li key={e.id}><a href={e.href} className="block rounded-md px-1 py-0.5 text-foreground no-underline hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
              <span className="block font-medium">{e.title}</span>{e.summary && <span className="block text-xs text-muted-foreground">{e.summary}</span>}</a></li>
          ))}
        </ul>
      )}
      <a href={m.href} aria-label={`进入话题「${m.name}」`} className="inline-flex items-center gap-1 self-start font-bold text-primary no-underline hover:underline focus-visible:outline-2 focus-visible:outline-ring">
        进入话题<ArrowRight className="size-3.5" aria-hidden /></a>
    </ToolCard>
  )
}
