import { useId, useState, type KeyboardEvent } from 'react'
import { Clock, FolderOpen, Search, X } from 'lucide-react'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import type { TopicSummary } from '@/types'
import { searchHref, topicPageHref } from './route'
import { navigate } from './router'
import { clearRecent, readRecent, saveRecent, suggestionsFor, type Suggestion } from './search-hints'

const PLACEHOLDER = '搜答案、原始讨论和面经，比如：什么时候该用多 agent'

/** The one search box (#898): every query lands on /search. A suggestion list offers recent
 * searches in this browser and topics. Arrow keys move through suggestions, Enter picks, Escape closes. */
export function SearchBox({ initial = '', autoFocus = false }: { initial?: string; autoFocus?: boolean }) {
  const [draft, setDraft] = useState(initial)
  const [open, setOpen] = useState(false), [active, setActive] = useState(-1), [recent, setRecent] = useState(readRecent)
  const topics = useResource<{ items: TopicSummary[] }>('/api/public/topics', { publicOnly: true, validate: hasItems })
  const topicId = new Map((topics.data?.items ?? []).filter(t => t.entryCount > 0).map(t => [t.name, t.id]))
  const items = suggestionsFor(draft, { recent, topics: [...topicId.keys()] }).slice(0, 8)
  const listId = useId()
  const go = (q: string) => {
    const text = q.trim().slice(0, 120)
    if (!text) return
    setRecent(saveRecent(text)); setOpen(false); setDraft(text)
    navigate(searchHref(text))
  }
  const pick = (s: Suggestion) => s.kind === 'topic' ? (setOpen(false), navigate(topicPageHref(topicId.get(s.text)!))) : go(s.text)
  // -1 is "back in the text box"; moving past either end wraps through it.
  const onKey = (e: KeyboardEvent) => {
    const n = items.length
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n) {
      e.preventDefault(); setOpen(true)
      setActive(i => e.key === 'ArrowDown' ? (i + 1 >= n ? -1 : i + 1) : (i <= -1 ? n - 1 : i - 1))
    } else if (e.key === 'Escape') setOpen(false)
    else if (e.key === 'Enter' && open && active >= 0 && active < items.length) { e.preventDefault(); pick(items[active]) }
  }
  return (
    <form role="search" className="relative flex max-w-205 flex-nowrap items-center gap-2.5" onSubmit={e => { e.preventDefault(); go(draft) }}>
      {/* 390 宽时和按钮同一行。360px 的 flex-basis 会把按钮挤到下一行。 */}
      <div className="flex h-14.5 min-w-0 flex-1 items-center rounded-2xl border-[1.5px] border-filo-ink bg-card dark:border-primary">
        <Search className="ml-5 size-5 shrink-0 text-muted-foreground max-sm:ml-3" />
        <label htmlFor={`${listId}-q`} className="sr-only">搜索</label>
        <input id={`${listId}-q`} type="search" role="combobox" aria-expanded={open && items.length > 0} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 && active < items.length ? `${listId}-${active}` : undefined}
          maxLength={120} value={draft} autoFocus={autoFocus} autoComplete="off" placeholder={PLACEHOLDER}
          onChange={e => { setDraft(e.target.value); setOpen(true); setActive(-1) }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKey}
          className="h-full min-w-0 flex-1 bg-transparent px-3 text-[17px] outline-none max-sm:px-2 max-sm:text-base" />
        {draft && <button type="button" aria-label="清空" onMouseDown={e => e.preventDefault()} onClick={() => { setDraft(''); setActive(-1) }} className="mr-3 flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted max-sm:mr-2"><X className="size-4" /></button>}
      </div>
      <button type="submit" className="h-14.5 shrink-0 rounded-2xl bg-primary px-7 text-base font-bold text-primary-foreground max-sm:px-4">搜索</button>
      {open && items.length > 0 && (
        <ul id={listId} role="listbox" aria-label="搜索建议" className="absolute top-16 left-0 z-30 flex w-full max-w-170 flex-col rounded-2xl border bg-popover p-1.5 shadow-lg">
          {items.map((s, i) => (
            <li key={s.kind + s.text} id={`${listId}-${i}`} role="option" aria-selected={i === active} onMouseDown={e => e.preventDefault()} onClick={() => pick(s)} onMouseEnter={() => setActive(i)}
              className={`flex cursor-pointer items-center gap-3 rounded-xl px-3.5 py-2.5 text-[15px] ${i === active ? 'bg-muted' : ''}`}>
              {s.kind === 'recent' ? <Clock className="size-4 text-muted-foreground" /> : <FolderOpen className="size-4 text-muted-foreground" />}
              <span className="min-w-0 flex-1 truncate">{s.text}</span>
              <span className="text-xs text-muted-foreground">{s.kind === 'recent' ? '最近搜过' : '打开话题'}</span>
            </li>
          ))}
          {recent.length > 0 && <li role="presentation" className="flex justify-end px-2 pt-1"><button type="button" onMouseDown={e => e.preventDefault()} onClick={() => { clearRecent(); setRecent([]) }} className="text-xs text-muted-foreground hover:text-foreground">清除搜索记录</button></li>}
        </ul>
      )}
    </form>
  )
}
