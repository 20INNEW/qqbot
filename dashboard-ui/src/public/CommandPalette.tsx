import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowRight, Clock, CornerDownLeft, FileText, FolderOpen, MessageCircleQuestion, Search } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { TypeChip } from '@/components/site/EntryCard'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import { typeLabel } from '@/site-presets'
import type { PageData, PublicEntry, TopicSummary } from '@/types'
import type { NavLink } from '@/site-nav'
import { entryHref, searchHref, topicPageHref } from './route'
import { navigate } from './router'
import { readRecent, saveRecent } from './search-hints'
import { excerpt } from './present'
import { shortcutLabel } from './palette-keys'
import { useAgent } from './use-agent'
import { searchAskHref } from './search-ask'
import { SEARCH_RATE_LIMIT_HINT, SEARCH_RATE_LIMIT_TITLE } from './analytics'
import { useSearchLimit } from './search-limit'

type Item = { key: string; group: string; label: ReactNode; hint?: string; icon: ReactNode; href: string; remember?: string }

function useDebounced(value: string, ms: number) {
  const [settled, setSettled] = useState(value)
  useEffect(() => { const t = setTimeout(() => setSettled(value), ms); return () => clearTimeout(t) }, [value, ms])
  return settled
}

/** Global search and jump (Ctrl/⌘ K): pages, topics, recent searches and, as you type, matching
 * entries plus the 搜索 actions, which all land on /search (#898). The site remounts it on every open, so it starts empty. */
export function CommandPalette({ open, onOpenChange, links }: { open: boolean; onOpenChange: (open: boolean) => void; links: NavLink[] }) {
  const [q, setQ] = useState(''), [active, setActive] = useState(0)
  const typed = useDebounced(q.trim().slice(0, 120), 180)
  const entries = useResource<PageData<PublicEntry>>(open && typed ? `/api/public/entries?${new URLSearchParams({ q: typed, page: '1', pageSize: '6' })}` : null, { publicOnly: true, validate: hasItems, keep: true })
  const limited = useSearchLimit(open ? entries : {}, 'header', typed)
  const topics = useResource<{ items: TopicSummary[] }>(open ? '/api/public/topics' : null, { publicOnly: true, validate: hasItems })
  const listId = useId()
  const canAsk = !!useAgent()?.available
  const text = q.trim(), match = (s: string) => !text || s.toLowerCase().includes(text.toLowerCase())

  const items: Item[] = []
  if (text) {
    // #898: one search. Every query lands on /search, which covers answers, discussions, 精华 and 面经.
    items.push({ key: 'kb', group: '搜索', label: <>在答案里搜「<b>{excerpt(text, 24)}</b>」</>, icon: <Search className="size-4" />, href: searchHref(text), remember: text })
    // #731: the same box asks 夹夹: /search with the answer started under the results.
    if (canAsk) items.push({ key: 'ask', group: '搜索', label: <>让夹夹回答「<b>{excerpt(text, 24)}</b>」</>, icon: <MessageCircleQuestion className="size-4" />, href: searchAskHref(text), remember: text })
    for (const e of typed === text.slice(0, 120) ? entries.data?.items ?? [] : []) items.push({ key: `e:${e.id}`, group: '答案', label: <span className="flex min-w-0 items-center gap-2.5"><TypeChip type={e.type} label={typeLabel(e.type)} /><span className="truncate">{e.title}</span></span>, icon: <FileText className="size-4" />, href: entryHref(e.id, e.path) })
  } else {
    for (const r of readRecent()) items.push({ key: `r:${r}`, group: '最近搜过', label: r, icon: <Clock className="size-4" />, href: searchHref(r), remember: r })
  }
  // A folder holds answers (#905): folders without one are not offered, and the hint counts answers.
  for (const t of (topics.data?.items ?? []).filter(t => t.entryCount > 0 && match(t.name))) {
    items.push({ key: `t:${t.id}`, group: '话题', label: t.name, hint: `${t.entryCount} 条答案`, icon: <FolderOpen className="size-4" />, href: topicPageHref(t.slug ?? t.id) })
  }
  for (const l of links.filter(l => match(l.label))) items.push({ key: `p:${l.href}`, group: '页面', label: l.label, icon: <ArrowRight className="size-4" />, href: l.href })

  const at = Math.min(active, items.length - 1)
  const run = (item: Item) => {
    if (item.remember) saveRecent(item.remember)
    onOpenChange(false)
    navigate(item.href)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive(i => (Math.min(i, items.length - 1) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length) }
    else if (e.key === 'Enter' && items[at]) { e.preventDefault(); run(items[at]) }
  }
  useEffect(() => { document.getElementById(`${listId}-${at}`)?.scrollIntoView({ block: 'nearest' }) }, [at, listId])

  let lastGroup = ''
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* No open/close motion: a keyboard-first palette opened many times a session should be instant. */}
      <DialogContent showCloseButton={false} overlayClassName="data-open:animate-none data-closed:animate-none" className="top-[18%] translate-y-0 gap-0 overflow-hidden rounded-2xl p-0 data-open:animate-none data-closed:animate-none sm:max-w-xl">
        <DialogTitle className="sr-only">搜索与跳转</DialogTitle>
        <DialogDescription className="sr-only">输入关键词搜索答案和原始讨论，或者跳到某个页面、话题。</DialogDescription>
        <div className="flex items-center gap-3 border-b px-5">
          <Search className="size-5 shrink-0 text-muted-foreground" />
          <input autoFocus role="combobox" aria-expanded aria-controls={listId} aria-activedescendant={items[at] ? `${listId}-${at}` : undefined}
            value={q} onChange={e => { setQ(e.target.value); setActive(0) }} onKeyDown={onKey} maxLength={120}
            placeholder={canAsk ? '搜答案、原始讨论，搜不到就让夹夹回答' : '搜答案、原始讨论，或者跳到某个页面'} className="h-15 min-w-0 flex-1 bg-transparent text-base outline-none" />
          <kbd className="rounded-md border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">Esc</kbd>
        </div>
        <ul id={listId} role="listbox" aria-label="结果" className="max-h-[min(60vh,440px)] overflow-y-auto p-2">
          {limited && <li role="presentation" className="flex flex-col gap-0.5 px-3 py-3 text-sm"><span className="font-bold text-foreground">{SEARCH_RATE_LIMIT_TITLE}</span><span className="text-muted-foreground">{SEARCH_RATE_LIMIT_HINT}</span></li>}
          {items.length ? items.map((item, i) => {
            const head = item.group !== lastGroup ? (lastGroup = item.group) : null
            return [
              head && <li key={`g:${head}`} role="presentation" className="px-3 pt-3 pb-1.5 text-xs text-muted-foreground first:pt-1">{head}</li>,
              <li key={item.key} id={`${listId}-${i}`} role="option" aria-selected={i === at} onMouseMove={() => setActive(i)} onClick={() => run(item)}
                className={`flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-[15px] ${i === at ? 'bg-muted' : ''}`}>
                <span className="text-muted-foreground">{item.icon}</span>
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.hint && <span className="shrink-0 font-mono text-xs text-muted-foreground">{item.hint}</span>}
                {i === at && <CornerDownLeft className="size-3.5 shrink-0 text-muted-foreground" />}
              </li>,
            ]
          }) : limited ? null : <li className="px-3 py-8 text-center text-sm text-muted-foreground">没有匹配的页面或话题，回车也搜不到时换个说法试试。</li>}
        </ul>
        <div className="flex items-center gap-4 border-t px-5 py-2.5 text-xs text-muted-foreground">
          <span><kbd className="font-mono">↑↓</kbd> 选择</span><span><kbd className="font-mono">Enter</kbd> 打开</span><span className="ml-auto">随时按 <kbd className="font-mono">{shortcutLabel()}</kbd> 打开</span>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** The search button in the header or sidebar; it opens the palette. */
export function SearchTrigger({ onOpen, wide = false, className = '' }: { onOpen: () => void; wide?: boolean; className?: string }) {
  return (
    <button type="button" onClick={onOpen} aria-label="搜索（快捷键 Ctrl K）" aria-keyshortcuts="Control+K Meta+K"
      className={`flex h-11 items-center gap-2.5 rounded-xl border bg-card text-sm text-muted-foreground outline-none hover:border-foreground/30 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:h-9 ${wide ? 'w-full pr-2.5 pl-3.5' : 'w-11 justify-center max-sm:w-9 @min-[1100px]:w-48 @min-[1100px]:justify-start @min-[1100px]:pr-2.5 @min-[1100px]:pl-3.5'} ${className}`}>
      <Search className="size-4 shrink-0" /><span className={`flex-1 text-left ${wide ? '' : 'hidden @min-[1100px]:inline'}`}>搜索</span>
      <kbd className={`rounded-md border bg-muted px-1.5 py-0.5 font-mono text-[11px] ${wide ? '' : 'hidden @min-[1100px]:inline'}`}>{shortcutLabel()}</kbd>
    </button>
  )
}
