import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { ArrowUp, Search, Sparkles } from 'lucide-react'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import { Mascot } from '@/components/site/Mascot'
import type { Conversation, EntryStats, PageData } from '@/types'
import { AgentPanel } from './AgentPanel'
import { MAX_MESSAGE } from './agent'
import { agentEntryEvent, report } from './analytics'
import { statLine } from './entries'
import { beijingTime, publicText } from './present'
import { qaHref, searchHref } from './route'
import { navigate } from './router'
import { useAgent } from './use-agent'

const opts = { publicOnly: true, validate: hasItems }
type Asked = Extract<Conversation, { kind: 'qa' }>

/** The home page's first screen is 问夹夹: a chat box first, as in a chat app, and the
 * conversation it starts opens right here in the main column, not in a side panel. Questions members already
 * asked sit under the box and show 夹夹's recorded answer at no cost. When 夹夹 is off, the box searches. */
export function AskHome({ stats, signedIn, loginHref }: { stats?: EntryStats; signedIn: boolean; loginHref: string }) {
  const agent = useAgent()
  const live = !!agent?.available
  const [started, setStarted] = useState(false)
  const asked = useResource<PageData<Conversation>>('/api/public/conversations?page=1&pageSize=3&view=qa', opts)
  const examples = (asked.data?.items ?? []).flatMap((c): Asked[] => c.kind === 'qa' ? [c] : [])
  const [q, setQ] = useState('')
  const talking = !!agent && live && (started || agent.thread.length > 0)
  const box = useRef<HTMLDivElement>(null)
  // Asking here brings the whole conversation, follow-up box included, into view; coming back to an open one does not scroll.
  useEffect(() => { if (talking && started) box.current?.scrollIntoView({ block: 'start' }) }, [talking, started])
  if (talking) return <div ref={box} className="mx-auto w-full max-w-220 scroll-mt-4 max-sm:-mx-5 max-sm:w-auto max-sm:scroll-mt-0"><AgentPanel agent={agent} signedIn={signedIn} loginHref={loginHref} layout="page" /></div>
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const text = q.trim()
    if (!text) return
    if (!agent || !live) { navigate(searchHref(text)); return }
    report(agentEntryEvent('首页', agent.isAdmin))
    setStarted(true)
    void agent.send(text)
  }
  const example = (c: Asked) => {
    if (!agent || !live) return
    report(agentEntryEvent('示例', agent.isAdmin))
    setStarted(true)
    agent.showExample(publicText(c.question.text), publicText(c.answer.text), `${c.question.speaker} ${beijingTime(c.question.t)} 问过`)
  }
  // Enter sends, Shift+Enter is a new line, and Enter that picks a word in a Chinese input method never sends.
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
    e.preventDefault()
    e.currentTarget.form?.requestSubmit()
  }
  const facts = statLine(stats)
  return (
    // Like a chat app: on a phone the greeting fills the screen and the box sits at the bottom, under the thumb;
    // on a wide screen one large box sits in the middle of the first screen. The rest of the home page is below.
    <section className="flex flex-col items-center gap-6 text-center sm:min-h-[calc(100svh-9rem)] sm:justify-center max-sm:min-h-[calc(100svh-7.5rem)] max-sm:gap-4">
      <div className="flex flex-col items-center gap-4 max-sm:flex-1 max-sm:justify-center max-sm:gap-3">
        <Mascot mood="happy" size={72} className="max-sm:size-14" />
        <h1 className="max-w-[15em] font-heading text-[44px] leading-[1.15] break-keep text-balance max-sm:text-[26px]">{live ? '做 agent 卡住了？先问问我。' : '做 agent 卡住的时候，先来看有没有人问过。'}</h1>
        <p className="max-w-[32em] text-[17px] leading-relaxed text-pretty text-muted-foreground max-sm:text-[15px]">{live
          ? '群里做 agent 的工程师问过、答过、纠正过的问题，我都整理成了答案，每一条都能回到原话。'
          : '做 agent 的工程师在群里真实讨论，夹夹整理成能搜的答案，每条都能回到原话。'}</p>
      </div>
      <form role="search" onSubmit={submit} className="w-full max-w-190 max-sm:order-last">
        <label htmlFor="home-q" className="sr-only">{live ? '问夹夹' : '搜索'}</label>
        <div className="flex flex-col rounded-[28px] border-[1.5px] border-filo-ink bg-card text-left shadow-[0_24px_48px_-32px_rgba(37,45,110,0.65)] focus-within:ring-4 focus-within:ring-ring/40 dark:border-primary max-sm:rounded-[24px]">
          <div className="flex items-start gap-3 px-5 pt-4 max-sm:px-4 max-sm:pt-3">
            {live ? <Sparkles className="mt-1 size-5 shrink-0 text-muted-foreground" /> : <Search className="mt-1 size-5 shrink-0 text-muted-foreground" />}
            <textarea id="home-q" name="q" rows={1} maxLength={MAX_MESSAGE} required value={q} onChange={e => setQ(e.target.value)} onKeyDown={onKey} enterKeyHint={live ? 'send' : 'search'}
              placeholder="比如：多 agent 什么时候该拆"
              className="max-h-48 min-h-24 w-full resize-none bg-transparent text-lg leading-relaxed outline-none [field-sizing:content] placeholder:text-muted-foreground/70 max-sm:min-h-12 max-sm:text-base" />
          </div>
          <div className="flex items-center justify-between gap-3 pt-1 pr-3 pb-3 pl-5 max-sm:pl-4">
            <span className="min-w-0 truncate text-[13px] text-muted-foreground">{live ? '先翻群里整理好的答案，再带着出处回答' : '在答案和原始讨论里搜'}</span>
            <button type="submit" aria-label={live ? '问夹夹' : '搜索'} disabled={!q.trim()} className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-40">
              {live ? <ArrowUp className="size-5" /> : <Search className="size-5" />}
            </button>
          </div>
        </div>
      </form>
      {!!examples.length && (
        <div className="flex w-full max-w-190 flex-col items-center gap-2.5 max-sm:items-stretch">
          <span className="text-sm text-muted-foreground max-sm:text-left">{live ? '群友问过，点一个看夹夹当时怎么答' : '群友问过'}</span>
          <div className="flex max-w-full flex-wrap justify-center gap-2.5 max-sm:flex-col">
            {examples.map(c => live
              ? <button key={c.id} type="button" onClick={() => example(c)} title={publicText(c.question.text)} className="max-w-full rounded-2xl border bg-card px-4 py-2.5 text-left text-[15px] leading-snug text-foreground hover:border-filo-sky sm:max-w-[22em]"><span className="line-clamp-2 [overflow-wrap:anywhere]">{publicText(c.question.text)}</span></button>
              : <a key={c.id} href={qaHref(c.id, c.path)} title={publicText(c.question.text)} className="press max-w-full rounded-2xl border bg-card px-4 py-2.5 text-left text-[15px] leading-snug text-foreground no-underline hover:border-filo-sky sm:max-w-[22em]"><span className="line-clamp-2 [overflow-wrap:anywhere]">{publicText(c.question.text)}</span></a>)}
          </div>
        </div>
      )}
      {!!facts.length && <p className="font-mono text-[13px] text-muted-foreground tabular-nums max-sm:hidden">{[...facts, '每条都能回到原始讨论'].join(' · ')}</p>}
    </section>
  )
}
