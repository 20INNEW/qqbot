import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { ArrowUp, Check, Copy, Download, FileText, Loader2, PanelRightClose, RotateCw, Sparkles, Square, SquarePen, ThumbsDown, ThumbsUp, X } from 'lucide-react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import { Mascot } from '@/components/site/Mascot'
import { SafeText } from '@/components/site/SafeText'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import type { Conversation, PageData } from '@/types'
import { agentOffersRetry, answerRetryOffered, contextLabel, MAX_MESSAGE, OUTPUTTING, quotaNote, rateLimitText, REPEAT_PROMPT, sendBlocked, suggestions, threadSubtitle, TIMED_OUT, waitLabel, type AgentContext, type AgentContextKind, type AgentNotice, type WaitPhase } from './agent'
import { agentEntryEvent, exportEvent, applyAnswerFeedback, citedSource, FEEDBACK_REASONS, feedbackEvent, report, sourceClickEvent, type AnswerFeedbackSelection, type FeedbackReason } from './analytics'
import { useFeedbackImpression } from './use-impression'
import { canVote, chooseStored, loadVote, saveFeedback, selectionOf } from './answer-feedback'
import { SupportReport } from './SupportReport'
import { beijingTime, excerpt, publicText } from './present'
import { LoginCtaLink } from './LoginCtaLink'
import { buildMarkdown, canExport, exportFilename, exportRounds, EXPORT_SCOPES, type ExportAction, type ExportScope } from './agent-export'
import { useAgent, type AgentApi, type AgentMessage } from './use-agent'

// #1394/#1395: the cards an answer calls up. Lazy, and only mounted when an answer has a tool call, so the first screen carries none of it.
const ToolCallCards = lazy(() => import('./generative/ToolCallCards'))

const PAGE_KIND: Record<AgentContextKind, string> = { entry: '答案', topic: '专题', qa: '原始讨论', interview: '面经', report: '周报' }
const trackEntry = (agent: Pick<AgentApi, 'isAdmin'>, entry: string, kind?: string) => report(agentEntryEvent(entry, agent.isAdmin, kind))

/** The refusal line. A rate limit counts down from Retry-After and then goes away; other notices stay as written (#1632). */
export function NoticeLine({ notice, onDone }: { notice: AgentNotice; onDone?: () => void }) {
  const done = useRef(onDone)
  done.current = onDone
  const stamp = notice.kind === 'rate_limited' ? notice.retryAfter : undefined
  const mark = `${notice.kind}:${stamp ?? ''}:${notice.text}`
  const [seen, setSeen] = useState(mark)
  const [left, setLeft] = useState(stamp)
  if (mark !== seen) { setSeen(mark); setLeft(stamp) }
  useEffect(() => {
    if (stamp === undefined) return
    const started = Date.now()
    const id = window.setInterval(() => {
      const remain = stamp - Math.floor((Date.now() - started) / 1000)
      if (remain <= 0) { window.clearInterval(id); setLeft(0); done.current?.(); return }
      setLeft(remain)
    }, 1000)
    return () => window.clearInterval(id)
  }, [stamp])
  if (notice.kind !== 'rate_limited') return <>{notice.text}</>
  return <>{rateLimitText(left)}</>
}

// Width of the docked panel: follows the screen until the reader drags its edge, then stays put.
const WIDTH = 'qqbot.agentWidth'
/** #1232: the feedback-failed toast has its own toaster, so it sits above the composer without moving other pages' toasts. */
export const FEEDBACK_TOASTER = 'agent-feedback'
/** #1236: sonner's default 356px toast plus the 16px right offset is wider than the narrowest panel (360px), so it hung ~12px out of the left edge. Keep 16px on both sides of the panel. */
export const FEEDBACK_TOAST_WIDTH = 'min(356px, calc(var(--agent-w) - 32px))'
const COMPOSER_GAP = 'calc(var(--agent-composer-h, 9rem) + 0.5rem)'
const AUTO_WIDTH = 'clamp(360px, 28vw, 520px)'
// The home page's conversation: its toasts size against this, as the docked panel's do against its width.
const PAGE_WIDTH = '640px'
const clampWidth = (w: number) => Math.round(Math.min(Math.max(w, 320), Math.min(760, window.innerWidth * 0.55)))
function storedWidth() { try { const w = Number(localStorage.getItem(WIDTH)); return w > 0 ? w : null } catch { return null } }
function saveWidth(w: number | null) { try { if (w) localStorage.setItem(WIDTH, String(w)); else localStorage.removeItem(WIDTH) } catch { /* storage blocked */ } }

/** 问夹夹 as the right column of the site (#227). It starts closed, and closes again when the reader
 * changes pages or reloads (#545). Visitors get real questions as zero-cost examples and one free
 * question, then a login that keeps what they wanted to ask. On phones it takes the whole screen. */
/** `layout="page"`: the same conversation as the home page's main column: no
 * docking, no resize edge, nothing to collapse into. Everything inside, from quota to login to follow-ups, is the panel's. */
export function AgentPanel({ agent, signedIn, loginHref, layout = 'dock' }: { agent: AgentApi; signedIn: boolean; loginHref: string; layout?: 'dock' | 'page' }) {
  const page = layout === 'page'
  const [width, setWidth] = useState(storedWidth)
  const panel = useRef<HTMLElement>(null)
  // While the edge is dragged, the width goes straight onto the panel's own style: setting state would
  // re-render the whole thread (markdown included) on every pointer move, and --agent-w is inherited, so
  // changing it restyles every node inside. React and --agent-w get the width once, on release.
  const dragged = useRef<number | null>(null)
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || !panel.current) return
    dragged.current = clampWidth(window.innerWidth - e.clientX)
    panel.current.style.width = `${dragged.current}px`
  }
  const endDrag = () => {
    const next = dragged.current
    if (next === null) return
    dragged.current = null
    flushSync(() => setWidth(next))
    panel.current?.style.removeProperty('width')
    saveWidth(next)
  }
  const nudge = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const next = clampWidth((width ?? e.currentTarget.parentElement!.offsetWidth) + (e.key === 'ArrowLeft' ? 24 : -24))
    setWidth(next); saveWidth(next)
  }
  const list = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null)
  // Snap again on the next frame: the answer's height is not in scrollHeight until after layout (#1709).
  useEffect(() => {
    const el = list.current
    if (!el) return
    const snap = () => { el.scrollTop = el.scrollHeight }
    snap()
    const frame = requestAnimationFrame(snap)
    return () => cancelAnimationFrame(frame)
  }, [agent.thread])
  const composer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = panel.current, el = composer.current
    if (!host || !el || typeof ResizeObserver === 'undefined') return
    const measure = () => host.style.setProperty('--agent-composer-h', `${el.offsetHeight}px`)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    const el = box.current
    if (agent.focusKey && el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length) }
  }, [agent.focusKey])
  const { setOpen } = agent
  useEffect(() => {
    // On phones the panel covers the page, so Escape closes it.
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape' && !matchMedia('(min-width: 1024px)').matches) setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setOpen])

  if (!agent.available) return agentOffersRetry(agent.status) ? <ClosedPanel agent={agent} signedIn={signedIn} loginHref={loginHref} /> : null
  const guestUsed = agent.quota?.tier === 'guest' && agent.quota.remaining <= 0 && !agent.busy
  const login = agent.notice?.kind === 'login' || (guestUsed && !signedIn)
  const locked = sendBlocked(agent.notice)
  const last = agent.thread.at(-1)
  const lastAnswer = agent.thread.findLast(m => m.role === 'agent')
  return (
    <>
      <aside ref={panel} aria-label="问夹夹" style={{ '--agent-w': page ? PAGE_WIDTH : width ? `${width}px` : AUTO_WIDTH } as CSSProperties}
        className={page
          ? 'flex h-[min(calc(100svh-2rem),860px)] w-full flex-col overflow-hidden rounded-[28px] border bg-background shadow-[0_18px_40px_-28px_rgba(37,45,110,0.5)] transition-opacity duration-200 ease-out starting:opacity-0 max-sm:h-svh max-sm:rounded-none max-sm:border-x-0 max-sm:shadow-none'
          : 'fixed inset-0 z-50 flex flex-col bg-background max-lg:transition-[opacity,translate] max-lg:duration-300 max-lg:ease-drawer max-lg:starting:translate-y-8 max-lg:starting:opacity-0 lg:relative lg:inset-auto lg:z-auto lg:h-svh lg:w-(--agent-w) lg:shrink-0 lg:border-l'}>
        {!page && <div role="separator" aria-orientation="vertical" aria-label="拖动调整问夹夹的宽度，双击恢复自动宽度" tabIndex={0}
          onPointerDown={e => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId) }} onPointerMove={drag}
          onPointerUp={endDrag} onLostPointerCapture={endDrag} onDoubleClick={() => { setWidth(null); saveWidth(null) }} onKeyDown={nudge}
          className="group absolute inset-y-0 -left-1.5 z-10 hidden w-3 cursor-col-resize touch-none outline-none lg:block">
          <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 transition-colors group-hover:bg-filo-sky group-focus-visible:bg-filo-sky group-active:bg-filo-sky" />
        </div>}
        {/* Same height as the site header (min-h-19 plus its border), so the two bottom lines meet. */}
        <div className={`flex shrink-0 items-center gap-3 border-b px-5 ${page ? 'h-16' : 'h-[calc(4.75rem+1px)]'}`}>
          <Mascot mood="calm" size={36} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-heading text-lg leading-tight">问夹夹</span>
            <span className="truncate text-xs text-muted-foreground">{threadSubtitle(agent.threadId, agent.title, agent.qqPrivateOff)}</span>
          </span>
          {canExport(signedIn, agent.thread) && !agent.busy && <ExportMenu agent={agent} />}
          {(agent.thread.length > 0 || agent.threadId) && <IconButton label="新对话" onClick={() => { trackEntry(agent, '新对话'); agent.reset() }}><SquarePen className="size-4" /></IconButton>}
          {!page && <IconButton label="收起问夹夹" onClick={() => agent.setOpen(false)}><PanelRightClose className="size-4" /></IconButton>}
        </div>

        {/* No bottom padding on the scroller itself: the pinned feedback row sticks to the padding edge, which would hold it 24px above the bottom (#1489). The space sits in the wrapper. */}
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-5 pt-6">
         <div className="pb-6">
          {agent.thread.length ? (
            <div className="flex flex-col gap-5">
              {agent.thread.map((m, i) => <Message key={m.id} message={m} label={m.example && m.role === 'user' ? m.example : ''} canRetry={answerRetryOffered({ last: m === last, first: i === 0, busy: agent.busy, login })} onRetry={agent.retry} isAdmin={agent.isAdmin} latest={m === lastAnswer} />)}
            </div>
          ) : <Intro agent={agent} />}
          <SupportReport signedIn={signedIn} loginHref={loginHref} isAdmin={agent.isAdmin} />
         </div>
        </div>

        <div ref={composer} className="border-t px-4 pt-3 pb-4">
          {agent.repeat && (
            <div role="status" className="mb-2.5 flex flex-col gap-2 rounded-xl bg-sky-soft px-3.5 py-2.5 text-[13px] leading-relaxed">
              <p>{REPEAT_PROMPT}</p>
              <span className="flex flex-wrap gap-2">
                <button type="button" onClick={agent.jumpToRepeat} className="flex h-8 items-center rounded-lg border bg-background px-3 text-xs font-bold hover:bg-muted">查看上一条回答</button>
                <button type="button" onClick={() => void agent.sendAnyway()} className="flex h-8 items-center rounded-lg border bg-background px-3 text-xs font-bold hover:bg-muted">仍然发送</button>
              </span>
            </div>
          )}
          {agent.notice && !login && (
            <div role="alert" className="mb-2.5 flex flex-col gap-2 rounded-xl bg-coral-soft px-3.5 py-2.5 text-[13px] leading-relaxed">
              <p><NoticeLine notice={agent.notice} onDone={() => agent.setNotice(null)} /></p>
              {agent.notice.kind === 'busy' && agent.draft.trim() && !agent.busy && <button type="button" onClick={() => void agent.stopAndSend()} className="flex h-8 items-center gap-1.5 self-start rounded-lg border bg-background px-3 text-xs font-bold hover:bg-muted"><Square className="size-3 fill-current" />停止上一句并发送</button>}
            </div>
          )}
          {agent.readOnly ? (
            // #901: QQ private chat is off. The history stays to read; asking goes to a new web conversation.
            <div className="flex flex-col gap-2.5 rounded-2xl border bg-card p-4">
              <span className="text-[13px] leading-relaxed text-muted-foreground">QQ 私聊问答已经停用，这里只能查看以前的记录。想接着问，可以开一个新对话，或者在群里 @夹夹。</span>
              <button type="button" onClick={() => { trackEntry(agent, '新对话'); agent.reset(); agent.ask('') }} className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-primary text-sm font-bold text-primary-foreground"><SquarePen className="size-4" />开一个新对话</button>
            </div>
          ) : login ? (
            <div className="flex flex-col gap-2.5 rounded-2xl border bg-card p-4">
              <span className="text-[15px] font-bold">登录后接着问</span>
              <span className="text-[13px] leading-relaxed text-muted-foreground">
                {agent.notice?.kind === 'login' ? agent.notice.text : '访客可以先免费问一次。登录后每天都能问，还能接着追问。'}
                {agent.draft && ' 你想问的话已经留着，登录回来还在输入框里。'}
              </span>
              <LoginCtaLink source="quota_exhausted" href={loginHref} className="press flex h-10 items-center justify-center rounded-xl bg-primary text-sm font-bold text-primary-foreground no-underline">用邮箱登录，不用密码</LoginCtaLink>
            </div>
          ) : <>
            {agent.attached && (
              <div className="mb-2 flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
                <FileText className="size-3.5 shrink-0" /><span className="truncate">关于{contextLabel(agent.attached)}</span>
                <button type="button" aria-label="不带上这一页" title="不带上这一页" onClick={agent.detach} className="ml-auto flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-muted"><X className="size-3.5" /></button>
              </div>
            )}
            {agent.queued !== null && (
              <div className="mb-2 flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
                <span className="shrink-0">等这句答完再问：</span><span className="truncate">{agent.queued}</span>
                <button type="button" aria-label="取消排队" title="取消排队" onClick={agent.cancelQueued} className="ml-auto flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-muted"><X className="size-3.5" /></button>
              </div>
            )}
            <form onSubmit={e => { e.preventDefault(); void agent.send() }} className="flex items-end gap-2 rounded-2xl border bg-card p-2 focus-within:border-foreground/40">
              <label htmlFor="agent-input" className="sr-only">问夹夹</label>
              <textarea id="agent-input" ref={box} rows={1} value={agent.draft} maxLength={MAX_MESSAGE} disabled={locked}
                onChange={e => agent.setDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void agent.send() } }}
                placeholder={signedIn ? '问夹夹，Enter 发送' : '问夹夹，访客可以先免费问一次'}
                className="max-h-40 min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-[15px] leading-6 outline-none disabled:opacity-50 [field-sizing:content]" />
              {agent.busy && <button type="button" onClick={agent.stop} aria-label="停止回答" title="停止回答" className="flex size-10 shrink-0 items-center justify-center rounded-xl border hover:bg-muted"><Square className="size-3.5 fill-current" /></button>}
              {agent.busy && agent.draft.trim() && !agent.queued && <button type="button" onClick={() => void agent.sendQueued()} aria-label="等这句答完再问" title="等这句答完再问" className="flex h-10 shrink-0 items-center justify-center rounded-xl border px-3 text-xs font-bold hover:bg-muted">答完再问</button>}
              {(!agent.busy || agent.draft.trim()) && <button type="submit" aria-label={agent.busy ? '停掉当前，回答这句' : '发送'} title={locked ? '今天的次数用完了' : agent.busy ? '停掉当前，回答这句' : '发送'} disabled={locked || !agent.draft.trim()} className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground disabled:opacity-35"><ArrowUp className="size-[18px]" /></button>}
            </form>
          </>}
          {!agent.readOnly && <p className="mt-2.5 text-center text-xs text-muted-foreground">{quotaNote(agent.quota)}</p>}
        </div>
        <Toaster id={FEEDBACK_TOASTER} style={{ '--width': FEEDBACK_TOAST_WIDTH } as CSSProperties} richColors position="bottom-right" offset={{ bottom: COMPOSER_GAP, right: 16 }} mobileOffset={{ bottom: COMPOSER_GAP, left: 16, right: 16 }} />
      </aside>
    </>
  )
}

/** #350: 夹夹 is temporarily off or the quota call failed. The entry stays, and this panel retries. */
function ClosedPanel({ agent, signedIn, loginHref }: { agent: AgentApi; signedIn: boolean; loginHref: string }) {
  return (
    <aside aria-label="问夹夹" className="fixed inset-0 z-50 flex flex-col bg-background max-lg:transition-[opacity,translate] max-lg:duration-300 max-lg:ease-drawer max-lg:starting:translate-y-8 max-lg:starting:opacity-0 lg:relative lg:inset-auto lg:z-auto lg:h-svh lg:w-(--agent-w) lg:shrink-0 lg:border-l" style={{ '--agent-w': AUTO_WIDTH } as CSSProperties}>
      <div className="flex h-[calc(4.75rem+1px)] shrink-0 items-center gap-3 border-b px-5">
        <Mascot mood="calm" size={36} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-heading text-lg leading-tight">问夹夹</span>
          <span className="truncate text-xs text-muted-foreground">暂时连不上</span>
        </span>
        <IconButton label="收起问夹夹" onClick={() => agent.setOpen(false)}><PanelRightClose className="size-4" /></IconButton>
      </div>
      <div className="flex min-h-0 flex-1 flex-col items-start gap-4 overflow-y-auto px-5 py-8">
        <Mascot mood="puzzled" size={64} />
        <h2 className="font-heading text-[26px] leading-tight">暂时连不上夹夹</h2>
        <p className="text-[15px] leading-relaxed text-muted-foreground">可能是网络或服务暂时出了问题，稍后再试。</p>
        <button type="button" onClick={agent.retryStatus} className="flex h-10 items-center gap-1.5 rounded-xl border bg-card px-4 text-sm font-bold"><RotateCw className="size-3.5" />重试</button>
        <SupportReport signedIn={signedIn} loginHref={loginHref} isAdmin={agent.isAdmin} />
      </div>
    </aside>
  )
}

/** Like reports at once. Dislike waits for a reason. The choice is stored per answer (#1204): it comes back after a
 * refresh, clicking it again does not clear it, and the vote can change once. */
/** The newest answer's feedback row is sticky, so it can sit on top of the text. The answer bubble keeps this much free space
 * under its last paragraph (the row's measured height, this until it is measured), and the row rests inside that space (#1489). */
const FEEDBACK_ROW_H = 52
const BUBBLE_PAD_Y = 12
const COLUMN_GAP = 8

function AnswerFeedback({ isAdmin, threadId, messageId, turnId, latest = false, nudge = false, rowHeight = FEEDBACK_ROW_H, onRowHeight }: { isAdmin: boolean; threadId?: string; messageId?: string; turnId?: string; latest?: boolean; nudge?: boolean; rowHeight?: number; onRowHeight?: (height: number) => void }) {
  const shown = useFeedbackImpression<HTMLSpanElement>({ surface: 'agent', threadId, messageId, turnId }, isAdmin)
  useEffect(() => {
    const el = shown.current
    if (!latest || !el || !onRowHeight || typeof ResizeObserver === 'undefined') return
    const measure = () => { if (el.offsetHeight > 0) onRowHeight(el.offsetHeight) }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [latest, onRowHeight, shown])
  const [selection, setSelection] = useState<AnswerFeedbackSelection>({ vote: null, reason: null })
  const [locked, setLocked] = useState(false)
  // The last choice the server confirmed (or none): a failed save puts the buttons back to it.
  const confirmed = useRef<{ selection: AnswerFeedbackSelection; locked: boolean }>({ selection: { vote: null, reason: null }, locked: false })
  const { vote, reason } = selection
  const voteId = canVote(turnId) ? turnId : undefined
  useEffect(() => {
    if (!voteId) return
    let live = true
    void loadVote(voteId).then(stored => { if (live && stored) { confirmed.current = { selection: selectionOf(stored), locked: stored.locked }; setSelection(confirmed.current.selection); setLocked(stored.locked) } })
    return () => { live = false }
  }, [voteId])
  const choose = (action: '赞' | '踩' | FeedbackReason) => {
    // Without a server turn id (an example, an old session) nothing is stored, so the old toggle stays.
    const next = voteId ? chooseStored(selection, action, locked) : { ...applyAnswerFeedback(selection, action), save: null }
    setSelection(next.selection)
    if (next.event) {
      const picked = next.event.vote === '踩' ? { reason: next.event.reason } : {}
      report(feedbackEvent(next.event.vote, { isAdmin, threadId, messageId, ...picked }))
    }
    if (next.save && voteId) void saveFeedback(voteId, next.save).then(out => {
      if (out.status === 'unavailable') {
        toast.error('反馈没发出去，稍后再试', { toasterId: FEEDBACK_TOASTER })
        setSelection(confirmed.current.selection); setLocked(confirmed.current.locked)
        return
      }
      confirmed.current = { selection: selectionOf(out.stored), locked: out.stored.locked }
      setSelection(confirmed.current.selection); setLocked(out.stored.locked)
    })
  }
  const button = (next: '赞' | '踩', Icon: typeof ThumbsUp) => (
    <button type="button" aria-pressed={vote === next} aria-label={next === '赞' ? '有用' : '没用'} disabled={locked && vote !== next} onClick={() => choose(next)} className={`flex size-8 items-center justify-center rounded-lg max-sm:size-11 disabled:opacity-40 ${vote === next ? 'bg-primary/30 text-primary hover:bg-primary/40' : 'text-muted-foreground hover:bg-muted'}`}><Icon className={vote === next ? 'size-3.5 fill-current' : 'size-3.5'} /></button>
  )
  // The newest answer keeps its buttons in reach while a long answer is read: they stick to the bottom of the list until the answer ends (#1464).
  return (
    <span ref={shown} data-feedback={latest ? 'latest' : 'answer'} style={latest ? { marginTop: -(rowHeight + COLUMN_GAP) } : undefined} className={`flex flex-col items-start gap-1.5 ${latest ? 'sticky bottom-0 rounded-b-[18px] bg-sky-soft px-2 py-1' : ''}`}>
      {nudge && !vote && <button type="button" onClick={() => choose('踩')} className="min-h-7 text-left text-[13px] text-link max-sm:min-h-11 max-sm:py-2.5">这条没帮上忙？点一下告诉夹夹</button>}
      <span className="flex items-center gap-1">{button('赞', ThumbsUp)}{button('踩', ThumbsDown)}{vote && <span className="ml-1 text-xs text-muted-foreground">{locked ? '谢谢反馈，已改选过一次' : '谢谢反馈，可以改选一次'}</span>}</span>
      {vote === '踩' && (
        <span role="group" aria-label="点踩的原因" className="flex flex-wrap gap-1.5">
          {FEEDBACK_REASONS.map(item => (
            <button key={item} type="button" aria-pressed={reason === item} onClick={() => choose(item)} className={`h-7 rounded-full border px-2.5 text-xs max-sm:h-11 max-sm:px-3.5 max-sm:text-sm ${reason === item ? 'border-foreground bg-muted font-bold' : 'bg-card text-muted-foreground hover:border-foreground/30'}`}>{item}</button>
          ))}
        </span>
      )}
    </span>
  )
}

const EXPORT_LABEL: Record<ExportScope, '全部轮次' | '最后几轮' | '只要回答'> = { all: '全部轮次', last: '最后几轮', answers: '只要回答' }
const done = (text: string) => toast.success(text, { toasterId: FEEDBACK_TOASTER })

/** #1462: copy the whole conversation, or take it away as Markdown. Built in the browser from the open
 * conversation: no request, no model call, no daily question spent. Phones share (or copy); desktops download a .md file. */
function ExportMenu({ agent }: { agent: AgentApi }) {
  const [open, setOpen] = useState(false), [scope, setScope] = useState<ExportScope>('all'), [copied, setCopied] = useState(false)
  const rounds = exportRounds(agent.thread).length
  const run = async (action: '复制' | '导出') => {
    const now = new Date()
    const text = buildMarkdown(agent.thread, { title: agent.title, origin: location.origin, now, scope })
    const name = exportFilename(agent.title || text.split('\n')[0].replace(/^#\s*/, ''), now)
    const track = (a: ExportAction) => report(exportEvent(a, EXPORT_LABEL[scope], rounds, agent.isAdmin))
    if (action === '复制') {
      try { await navigator.clipboard.writeText(text) } catch { toast.error('没能复制，试试导出 Markdown', { toasterId: FEEDBACK_TOASTER }); return }
      track('复制'); setCopied(true); window.setTimeout(() => setCopied(false), 1500); done('已复制整段对话'); return
    }
    if (matchMedia('(pointer: coarse)').matches && typeof navigator.share === 'function') {
      try { await navigator.share({ title: name, text }); track('分享'); return } catch (e) { if ((e as Error)?.name === 'AbortError') return }
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    track('下载'); done('已导出 Markdown')
  }
  return (
    <span className="relative">
      <IconButton label="复制或导出对话" onClick={() => setOpen(o => !o)}>{copied ? <Check className="size-4" /> : <Download className="size-4" />}</IconButton>
      {open && (
        <div role="dialog" aria-label="复制或导出对话" className="absolute top-full right-0 z-20 mt-2 flex w-64 max-w-[calc(100vw-2.5rem)] flex-col gap-3 rounded-2xl border bg-card p-3 shadow-lg">
          <div role="radiogroup" aria-label="导出范围" className="flex flex-wrap gap-1.5">
            {EXPORT_SCOPES.map(s => (
              <button key={s.scope} type="button" role="radio" aria-checked={scope === s.scope} onClick={() => setScope(s.scope)}
                className={`h-8 rounded-full border px-3 text-xs ${scope === s.scope ? 'border-foreground bg-muted font-bold' : 'bg-card text-muted-foreground hover:border-foreground/30'}`}>{s.label}</button>
            ))}
          </div>
          <button type="button" onClick={() => void run('复制')} className="flex h-10 items-center justify-center gap-1.5 rounded-xl border text-sm font-bold hover:bg-muted"><Copy className="size-3.5" />复制整段对话</button>
          <button type="button" onClick={() => void run('导出')} className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-primary text-sm font-bold text-primary-foreground"><Download className="size-3.5" />导出 Markdown</button>
          <span className="text-xs leading-relaxed text-muted-foreground">不占每日次数，共 {rounds} 轮。</span>
        </div>
      )}
    </span>
  )
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return <button type="button" aria-label={label} title={label} onClick={onClick} className="flex size-9 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground">{children}</button>
}

function WaitLine({ phase, startedAt }: { phase: WaitPhase; startedAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  return <span role="status" className="tabular-nums">{waitLabel(phase, now - startedAt)}</span>
}

/** One chat bubble. Also used for the answer under the /search results (#731). */
export function Message({ message: m, label, canRetry, onRetry, isAdmin, latest = false }: { message: AgentMessage; label: string; canRetry: boolean; onRetry: () => void; isAdmin: boolean; latest?: boolean }) {
  const [rowHeight, setRowHeight] = useState(FEEDBACK_ROW_H)
  if (m.role === 'user') return (
    <div id={`agent-msg-${m.id}`} className="flex flex-col items-end gap-1.5 transition-[opacity,translate] duration-200 ease-out starting:translate-y-1.5 starting:opacity-0">
      {label && <span className="self-start text-xs text-muted-foreground">示例：{label}，下面是夹夹当时的回答</span>}
      <div className="max-w-[88%] rounded-[18px_18px_4px_18px] bg-primary px-4 py-2.5 text-[15px] leading-relaxed text-primary-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</div>
    </div>
  )
  const reserve = latest && m.state === 'done' && !!m.text && !m.fixed
  return (
    <div id={`agent-msg-${m.id}`} data-agent-answer={latest ? 'latest' : undefined} className="flex items-start gap-2.5 transition-[opacity,translate] duration-200 ease-out starting:translate-y-1.5 starting:opacity-0">
      <Mascot mood={m.state === 'failed' ? 'puzzled' : 'calm'} size={30} className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div style={reserve ? { paddingBottom: rowHeight + BUBBLE_PAD_Y } : undefined} className="prose-roomy rounded-[4px_18px_18px_18px] bg-sky-soft px-4 py-3">
          {m.state === 'streaming' && !m.text && <span className="mb-2 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /><WaitLine phase={m.phase ?? 'thinking'} startedAt={m.startedAt ?? Date.now()} /></span>}
          {m.state === 'streaming' && !!m.text && <span className="mb-2 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{OUTPUTTING}</span>}
          {m.text ? <SafeText text={m.text} onLink={(href, title) => { const source = citedSource(href, location.origin); if (source) report(sourceClickEvent({ ...source, title }, isAdmin)) }} /> : m.state === 'streaming'
            ? null
            : m.state === 'stopped' ? <span className="text-sm text-muted-foreground">这一句没有答完。</span> : <span className="text-sm text-muted-foreground">没有收到回答。</span>}
          {!!m.toolCalls?.length && <Suspense fallback={null}><ToolCallCards calls={m.toolCalls} /></Suspense>}
        </div>
        {m.state === 'done' && m.text && !m.fixed && <AnswerFeedback isAdmin={isAdmin} threadId={m.threadId} messageId={m.trackId || m.id} turnId={m.trackId} latest={latest} nudge={m.nudge === true} rowHeight={rowHeight} onRowHeight={setRowHeight} />}
        {m.state === 'stopped' && <span className="text-xs text-muted-foreground">已停止</span>}
        {m.state === 'failed' && (
            <span className="flex items-center gap-2 text-xs text-muted-foreground">{m.reason === 'timeout' ? TIMED_OUT : '回答中断了'}
            {canRetry && <button type="button" onClick={onRetry} className="flex items-center gap-1 font-bold text-link"><RotateCw className="size-3" />重新问一次</button>}
          </span>
        )}
      </div>
    </div>
  )
}

/** The empty panel: who 夹夹 is, what to ask here, and questions members already asked. */
function Intro({ agent }: { agent: AgentApi }) {
  const asked = useResource<PageData<Conversation>>('/api/public/conversations?page=1&pageSize=3&view=qa', { publicOnly: true, validate: hasItems })
  const examples = (asked.data?.items ?? []).flatMap(c => c.kind === 'qa' ? [c] : [])
  return (
    <div className="flex flex-col gap-7">
      <div className="flex flex-col items-start gap-3">
        <Mascot mood="curious" size={64} />
        <h2 className="font-heading text-[26px] leading-tight">有问题，直接问我</h2>
        <p className="text-[15px] leading-relaxed text-muted-foreground">我是夹夹，群里的 AI 助手。我会先翻已经整理好的答案和群里的公开讨论，再带着出处回答你；想深入的，可以让我展开讲，或者整理成你自己的笔记。</p>
      </div>
      <section className="flex flex-col gap-2">
        <h3 className="text-[13px] font-bold text-muted-foreground">{agent.attached ? '关于这一页，可以这样问' : '试试这样问'}</h3>
        {suggestions(agent.attached).map(s => (
          <button key={s.prompt} type="button" title={s.prompt} onClick={() => { trackEntry(agent, '推荐问题'); agent.ask(s.prompt) }} className="flex items-center gap-2.5 rounded-xl border bg-card px-3.5 py-2.5 text-left text-sm hover:border-filo-sky">
            <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />{s.label}
          </button>
        ))}
      </section>
      {!!examples.length && (
        <section className="flex flex-col gap-2">
          <h3 className="text-[13px] font-bold text-muted-foreground">群友问过我</h3>
          {examples.map(c => (
            <button key={c.id} type="button" onClick={() => { trackEntry(agent, '示例'); agent.showExample(publicText(c.question.text), publicText(c.answer.text), `${c.question.speaker} ${beijingTime(c.question.t)} 问过`) }} className="flex flex-col gap-1 rounded-xl bg-secondary/60 px-3.5 py-2.5 text-left hover:bg-secondary">
              <span className="line-clamp-2 text-sm leading-relaxed">{excerpt(c.question.text, 70)}</span>
              <span className="text-xs text-muted-foreground">看夹夹当时怎么回答 →</span>
            </button>
          ))}
        </section>
      )}
    </div>
  )
}

/** Filo in the bottom-right corner while the panel is closed. Shown only from 1440, where the gutter
 * beside the 1240px page frame holds it; narrower it covers the right column and the footer, and the
 * header button opens the panel (#824). */
export function AgentLauncher({ agent }: { agent: AgentApi }) {
  if (!agent.shown || agent.open) return null
  return (
    <button type="button" onClick={() => { trackEntry(agent, '右下角'); agent.setOpen(true) }} aria-label="打开问夹夹" title="问夹夹"
      className="group fixed right-6 bottom-6 z-30 hidden items-center gap-2 rounded-full border bg-card py-1.5 pr-4.5 pl-1.5 shadow-[0_12px_32px_-12px_rgba(37,45,110,0.45)] transition-[scale,border-color] duration-150 ease-out hover:border-filo-sky min-[1440px]:flex">
      <Mascot mood="happy" size={44} /><span className="text-[15px] font-bold">问夹夹</span>
    </button>
  )
}

/** The header button that opens the panel; the open panel closes itself. */
export function AgentToggle({ agent, wide = false }: { agent: AgentApi; wide?: boolean }) {
  if (!agent.shown || agent.open) return null
  return (
    <button type="button" onClick={() => { trackEntry(agent, wide ? '侧栏' : '顶栏'); agent.setOpen(true) }} aria-label="问夹夹" className={`flex h-11 items-center gap-2 rounded-xl border bg-card px-3.5 text-[15px] font-bold hover:border-filo-sky max-sm:h-9 max-sm:px-2 ${wide ? 'w-full justify-center' : ''}`}>
      <Sparkles aria-hidden="true" className="size-4" /><span className={wide ? '' : 'hidden lg:inline'}>问夹夹</span>
    </button>
  )
}

/** One button on the empty 面经 page (#1335): opens the panel with a question about how to submit. Nothing when 问夹夹 is unavailable. */
export function AskHowToSubmit({ prompt }: { prompt: string }) {
  const agent = useAgent()
  if (!agent?.available) return null
  return (
    <button type="button" onClick={() => { trackEntry(agent, '页面', '面经'); agent.ask(prompt) }} className="inline-flex h-11 items-center gap-2 self-start rounded-full border bg-card px-4 text-[15px] hover:border-filo-sky">
      <Mascot mood="calm" size={24} />问夹夹怎么投稿
    </button>
  )
}

/** "问夹夹" entries on a page: open the panel with a question about this page filled in. */
export function AskChips({ context, className = '' }: { context: AgentContext; className?: string }) {
  const agent = useAgent()
  if (!agent?.available) return null
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <span className="flex items-center gap-1.5 text-sm text-muted-foreground"><Mascot mood="calm" size={24} />问夹夹</span>
      {suggestions(context).map(s => (
        <button key={s.label} type="button" onClick={() => { trackEntry(agent, '页面', PAGE_KIND[context.kind]); agent.ask(s.prompt, context) }} className="h-9 rounded-full border bg-card px-3.5 text-sm hover:border-filo-sky">{s.label}</button>
      ))}
    </div>
  )
}
