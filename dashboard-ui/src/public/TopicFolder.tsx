import type { CSSProperties } from 'react'
import { FileText, FolderOpen } from 'lucide-react'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import type { PageData, PublicEntry, TopicSummary } from '@/types'
import { chipClass, dotClass, typeLabel } from '@/site-presets'
import { topicHref } from './route'
import { stepNo } from './entries'

// A topic is shown as a directory: steps are sub-directories, entries are the files in them.
// Folder colours cycle through the palette; the tab and back panel are the deeper shade.
// Dark mode uses deeper shades so the folders do not glare.
const FOLDERS = [
  { back: 'bg-filo-sky dark:bg-[#2c4f73]', front: 'bg-sky-soft', ink: 'text-filo-ink dark:text-foreground' },
  { back: 'bg-filo-cream dark:bg-[#5c4b2b]', front: 'bg-secondary', ink: 'text-filo-ink dark:text-foreground' },
  { back: 'bg-[#ffc9b9] dark:bg-[#6d3528]', front: 'bg-coral-soft', ink: 'text-filo-ink dark:text-foreground' },
  { back: 'bg-filo-ink dark:bg-[#3b4182]', front: 'bg-chip-read', ink: 'text-[#fbf7ef]' },
]
const counts = (t: TopicSummary) => [t.steps.length && `${t.steps.length} 个子目录`, `${t.entryCount} 个文件`].filter(Boolean).join(' · ')

/** A half-open folder: the back panel and tab, a few entries sticking out like sheets of paper, and
 * the front flap tilted forward; hovering opens it a little further. */
export function FolderCard({ topic, index }: { topic: TopicSummary; index: number }) {
  const color = FOLDERS[index % FOLDERS.length]
  const files = useResource<PageData<PublicEntry>>(`/api/public/entries?${new URLSearchParams({ topic: topic.id, page: '1', pageSize: '3' })}`, { publicOnly: true, validate: hasItems })
  const sheets = files.data?.items ?? []
  return (
    // This card still opens the knowledge-base filter, not the topic folder. topic_open waits
    // for a link that enters the folder (#532) and carries data-topic-track="open".
    <a href={topicHref(topic.id)} aria-label={`${topic.name}，${counts(topic)}`} className="group relative block h-80 text-foreground no-underline [perspective:1100px]">
      <span title={`${topic.id}/`} className={`absolute top-0 left-0 flex h-10 max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-t-[14px] px-5 font-mono text-[13px] font-medium ${color.back} ${color.ink}`}>
        <FolderOpen className="size-4 shrink-0" /><span className="truncate">{topic.id}/</span>
      </span>
      <span className={`absolute inset-x-0 top-9 bottom-0 rounded-[0_22px_22px_22px] ${color.back}`} />
      {sheets.map((e, i) => (
        // Up to three index cards fanned out side by side, each in its entry type's colour and ruled
        // like paper below the title.
        <span key={e.id} className={`absolute top-13 flex h-40 flex-col gap-1.5 overflow-hidden rounded-xl border border-black/5 px-4 py-3 shadow-[0_8px_18px_-12px_rgba(37,45,110,0.5)] transition-transform duration-250 ease-out [transform:rotate(var(--tilt))] group-hover:[transform:translateY(-14px)_rotate(var(--tilt))] group-focus-visible:[transform:translateY(-14px)_rotate(var(--tilt))] dark:border-white/10 ${chipClass(e.type)}`}
          style={{ left: `${[5, 29, 53][i]}%`, width: '42%', marginTop: [6, 0, 10][i], zIndex: 1 + i, '--tilt': `${[-4, 1.5, -2][i]}deg` } as CSSProperties}>
          <span className="flex items-center justify-between gap-2 font-mono text-[11px]">
            <span className="flex shrink-0 items-center gap-1.5 font-sans font-bold whitespace-nowrap"><span aria-hidden className={`size-1.5 shrink-0 rounded-full ${dotClass(e.type)}`} />{typeLabel(e.type)}</span>
            <span className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap opacity-60"><FileText className="size-3 shrink-0" />{stepNo(i)}.md</span>
          </span>
          <span className="line-clamp-2 text-sm leading-snug font-bold">{e.title}</span>
          <span aria-hidden className="mt-1 flex-1 bg-[repeating-linear-gradient(to_bottom,transparent_0,transparent_11px,currentColor_11px,currentColor_12px)] opacity-[0.12]" />
        </span>
      ))}
      <span className={`absolute inset-x-0 bottom-0 z-10 flex h-[54%] origin-bottom flex-col gap-2 rounded-[18px_18px_22px_22px] px-7 pt-6 pb-5 shadow-[0_-10px_24px_-16px_rgba(37,45,110,0.45)] transition-transform duration-250 ease-out [transform:rotateX(-12deg)] group-hover:[transform:rotateX(-24deg)] group-focus-visible:[transform:rotateX(-24deg)] ${color.front}`}>
        <span title={topic.name} className="truncate font-heading text-[28px] leading-tight">{topic.name}</span>
        {topic.intro && <span className="line-clamp-2 text-sm leading-relaxed text-muted-foreground">{topic.intro}</span>}
        <span className="mt-auto flex items-center justify-between gap-3">
          <span className="font-mono text-xs text-muted-foreground">{counts(topic)}</span>
          <span className="text-sm font-bold">打开目录 →</span>
        </span>
      </span>
    </a>
  )
}
