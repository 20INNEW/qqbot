import { Star } from 'lucide-react'
import { chipClass } from '@/site-presets'
import type { EntryCardData } from '@/public/entries'

/** The knowledge-base unit as a card: type, freshness, title, one-line conclusion, topic. `featured`
 * marks a 精选 entry where the reader also sees the others. */
export function EntryCard({ entry, featured = false }: { entry: EntryCardData; featured?: boolean }) {
  return (
    <a href={entry.href} className="flex h-full flex-col gap-3 rounded-[20px] border bg-card p-6 text-foreground no-underline transition-colors hover:border-filo-sky">
      <span className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <TypeChip type={entry.type} label={entry.label} />
        <span className="font-mono text-xs text-muted-foreground">截至 {entry.date}</span>
        {entry.stale && <StaleBadge />}
        {featured && <span className="ml-auto flex items-center gap-1 text-xs font-bold text-coral-ink"><Star className="size-3.5 fill-current" />推荐</span>}
      </span>
      <span className="font-heading text-[21px] leading-snug">{entry.title}</span>
      <span className="text-[15px] leading-7 text-muted-foreground">{entry.gist}</span>
      {entry.topic && <span title={entry.topic} className="mt-auto line-clamp-1 text-[13px] text-muted-foreground">专题 · {entry.topic}</span>}
    </a>
  )
}

export function TypeChip({ type, label }: { type: string; label: string }) {
  return <span className={`inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold ${chipClass(type)}`}><span aria-hidden className="size-1.5 rounded-full bg-current" />{label}</span>
}

export function StaleBadge() {
  return <span className="rounded-full border border-coral-ink/40 px-2 py-px text-xs text-coral-ink" title="价格、版本、产品动态这类信息变化快，读的时候留意截至日期">可能过期</span>
}
