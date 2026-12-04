// 问夹夹 side chat (#227): the streaming protocol of POST /api/agent/chat (#215) and the rules the
// panel follows. Pure, so it is unit-tested; the React state lives in use-agent.ts.
import type { ToolCall } from './generative/tool-calls.ts'
import { isAnswerProvider, type AnswerProvider } from './analytics.ts'

export type AgentContextKind = 'entry' | 'topic' | 'qa' | 'interview' | 'report'
/** The page the reader is on, sent along so 夹夹 answers about it (#271). */
export type AgentContext = { kind: AgentContextKind; id: string; title: string }
/** GET /api/agent/quota (#271). A missing or failed read is an outage (`agentStatus`), not a reason to hide 问夹夹.
 * `qqPrivateOff` (#901): QQ private chat is off (#852), so the QQ thread is read-only.
 * `copilotkit` (#1393): this Worker serves the CopilotKit runtime, so the panel asks over AG-UI. */
export type AgentQuota = { tier: 'guest' | 'account'; limit: number; remaining: number; qqPrivateOff?: boolean; copilotkit?: boolean }
export type NoticeKind = 'login' | 'quota' | 'busy' | 'rate_limited' | 'blocked' | 'off' | 'gone' | 'invalid' | 'failed'
/** `retryAfter` is the Retry-After wait, in seconds, for a rate limit (#1632). */
export type AgentNotice = { kind: NoticeKind; text: string; retryAfter?: number }
export type ChatOutcome = { status: 'done' | 'stopped' | 'failed'; text: string; remaining?: number; threadId?: string; turnId?: string; fixed?: true; retrieved?: number; firstTokenMs?: number; totalMs?: number; provider?: AnswerProvider; reason?: 'timeout'; /** #1394/#1395: card calls of a finished AG-UI answer. */ toolCalls?: ToolCall[] } | { status: 'refused'; text: ''; notice: AgentNotice; httpStatus?: 429 }

// Threads (#296): every conversation of a signed-in reader is a thread with its own memory; members
// also have the fixed "qq" thread, which is their QQ private chat.
export type ThreadOrigin = string
export type ThreadSummary = { id: string; title: string; origin: ThreadOrigin; createdAt: string | null; updatedAt: string | null; lastReadAt: string | null; unread: boolean }
export type ThreadList = { items: ThreadSummary[]; total: number; webTotal?: number; unread: number; page: number; pageSize: number }
export type ThreadTurn = { id: string; t: string; question: string; answer: string }
export const QQ_THREAD = 'qq'
/** Deleting (#225): one web thread, or all of them (`undefined`). The QQ thread is QQ memory and stays. */
export const canDelete = (id: string) => id !== QQ_THREAD
/** The QQ thread has no read mark (#1004): QQ private chat is off, so it is never unread. */
export const hasReadMark = (id: string) => id !== QQ_THREAD
/** #901: only an explicit `qqPrivateOff: true` turns the QQ thread read-only; without it nothing changes. */
export const qqPrivateOff = (quota: AgentQuota | null | undefined) => quota?.qqPrivateOff === true
/** The QQ thread while QQ private chat is off: its history opens, but there is no box to ask in. */
export const readOnlyThread = (id: string | null, off: boolean) => off && id === QQ_THREAD
export const QQ_OFF_SUBTITLE = 'QQ 私聊（已停用）· 只能查看'
/** The line under 问夹夹 in the panel header. */
export function threadSubtitle(id: string | null, title: string, off: boolean) {
  if (id === QQ_THREAD) return off ? QQ_OFF_SUBTITLE : 'QQ 私聊'
  return title || '只查群里公开的内容，回答带出处'
}
export const deletePath = (id?: string) => id === undefined ? '/api/agent/threads/delete-all' : `/api/agent/threads/${encodeURIComponent(id)}/delete`
/** Whether the thread open in the side chat went with a delete, so the panel starts over. */
export const deletedOpen = (open: string | null, id?: string) => !!open && canDelete(open) && (id === undefined || open === id)
/** The panel starts closed. A stored open flag and a wide screen do not reopen it after refresh (#545). */
export function panelOpenAfterLoad(): boolean {
  return false
}
/** Changing pages closes the panel. Staying on the same page keeps whatever the reader chose. */
export function panelOpenAfterPageChange(open: boolean, fromPage: string, toPage: string): boolean {
  return fromPage === toPage && open
}
/** The visitor home draws the conversation in the page, not in the docked panel. Leaving that page
 * would hide an answer the reader is looking at (#1709). Other page changes still close it (#545).
 * `afterPageChange` is {@link panelOpenAfterPageChange}. */
export function conversationStaysOpen(afterPageChange: boolean, fromPage: string, toPage: string, showingHomeConversation: boolean): boolean {
  if (fromPage === 'home' && toPage !== 'home' && showingHomeConversation) return true
  return afterPageChange
}

/** Inclusive: a repeat at exactly one minute still prompts; anything later does not (#1709). */
export const REPEAT_WINDOW_MS = 60_000
export const REPEAT_PROMPT = '刚刚已经回答过这一问'
/** The account's latest answered question. The text is only compared on this device; it is never sent as analytics. */
export type RecentQuestion = { text: string; at: number; accountKey: string; answerId: string }
/** Same account, same trimmed question, within {@link REPEAT_WINDOW_MS} of when that answer finished.
 * A different account, a different question, or a longer gap is not a repeat. No model call. */
export function sameQuestionAgain(latest: RecentQuestion | null, text: string, accountKey: string, now: number, windowMs = REPEAT_WINDOW_MS): RecentQuestion | null {
  if (!latest || !accountKey || latest.accountKey !== accountKey) return null
  const next = text.trim()
  if (!next || latest.text !== next) return null
  const age = now - latest.at
  if (!Number.isFinite(age) || age < 0 || age > windowMs) return null
  return latest
}
/** Where a thread started, in the reader's words. */
export function originLabel(origin: ThreadOrigin) {
  if (origin === 'qq_private') return 'QQ 私聊'
  if (origin.startsWith('qa:')) return '从原始讨论开始'
  if (origin.startsWith('entry:')) return '从答案开始'
  return '网页'
}

export const MAX_MESSAGE = 2000
/** #350: the quota read. `loading` hides the entry until the first answer arrives. `on` is the chat.
 * `error` is a temporary shutdown (404 while the web agent is off) or any other failure: the header
 * button and the corner launcher stay, and the panel offers a retry. */
export type AgentStatus = 'loading' | 'on' | 'error'
export const agentStatus = (res: { data?: unknown; error?: { kind: string; status: number } | null }): AgentStatus =>
  res.data ? 'on' : !res.error ? 'loading' : 'error'
/** The closed panel's retry. Only an outage has one; loading stays hidden and `on` is the chat. */
export const agentOffersRetry = (status: AgentStatus) => status === 'error'
/** 重新问一次 under a cut-off answer: only the last answer, not while one is running, and not for a visitor
 * whose free question is used up. Asking again would only be refused, so the login card below is the way on (#821). */
export const answerRetryOffered = ({ last, first, busy, login }: { last: boolean; first: boolean; busy: boolean; login: boolean }) => last && !first && !busy && !login
export const isQuota = (value: unknown): value is AgentQuota => {
  const v = value as AgentQuota | null
  return !!v && (v.tier === 'guest' || v.tier === 'account') && Number.isFinite(v.limit) && Number.isFinite(v.remaining)
}

export type SseEvent = { event: string; data: string }
/** Incremental text/event-stream parser: feed decoded chunks, get the complete events so far. */
export function sseParser() {
  let buffer = ''
  return (chunk: string): SseEvent[] => {
    buffer += chunk.replace(/\r\n?/g, '\n')
    const events: SseEvent[] = []
    let end = buffer.indexOf('\n\n')
    while (end !== -1) {
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      let event = 'message'
      const data: string[] = []
      for (const line of block.split('\n')) {
        if (!line || line.startsWith(':')) continue
        const colon = line.indexOf(':'), field = colon === -1 ? line : line.slice(0, colon)
        const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
        if (field === 'event') event = value
        else if (field === 'data') data.push(value)
      }
      if (data.length) events.push({ event, data: data.join('\n') })
      end = buffer.indexOf('\n\n')
    }
    return events
  }
}

/** A bind code typed into the box must not stay in sessionStorage: the fixed bind answer never stores it server-side either. */
export const hideBindCode = (text: string) => text.replace(/(?<![A-Za-z0-9])[sS]?-?[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}(?![A-Za-z0-9])/g, '[绑定码已隐藏]')
export type WaitPhase = 'thinking' | 'search'
type Step = { text: string; status: 'streaming' | 'done' | 'stopped' | 'failed'; remaining?: number; threadId?: string; turnId?: string; fixed?: true; retrieved?: number; provider?: AnswerProvider; phase?: WaitPhase; reason?: 'timeout' }
const readRetrieved = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined
const readPhase = (value: unknown): WaitPhase | undefined => value === 'search' ? 'search' : value === 'thinking' ? 'thinking' : undefined
/** delta appends, replace swaps everything shown (a retry or a filter rewrite), done is final.
 * status is progress before the answer text and does not change that text (#576). */
export function applyEvent(text: string, ev: SseEvent): Step {
  let data: { text?: unknown; code?: unknown; remaining?: unknown; threadId?: unknown; turnId?: unknown; fixed?: unknown; retrieved?: unknown; provider?: unknown; phase?: unknown } = {}
  try { data = JSON.parse(ev.data) } catch { return { text, status: 'streaming' } }
  const value = typeof data.text === 'string' ? data.text : ''
  const retrieved = readRetrieved(data.retrieved)
  const count = retrieved !== undefined ? { retrieved } : {}
  const turnId = typeof data.turnId === 'string' && data.turnId.trim() ? data.turnId.trim() : undefined
  const provider = isAnswerProvider(data.provider) ? data.provider : undefined
  const phase = readPhase(data.phase)
  if (ev.event === 'status') return phase ? { text, status: 'streaming', phase } : { text, status: 'streaming' }
  if (ev.event === 'delta') return { text: text + value, status: 'streaming' }
  if (ev.event === 'replace') return { text: value, status: 'streaming' }
  if (ev.event === 'done') return { text: value || text, status: 'done', ...(typeof data.remaining === 'number' && { remaining: data.remaining }), ...(typeof data.threadId === 'string' && data.threadId && { threadId: data.threadId }), ...(turnId && { turnId }), ...(data.fixed === true && { fixed: true as const }), ...(provider && { provider }), ...count }
  if (ev.event === 'error') return { text, status: data.code === 'aborted' ? 'stopped' : 'failed', ...(data.code === 'timeout' ? { reason: 'timeout' as const } : {}), ...count }
  return { text, status: 'streaming' }
}

/** Shown beside an answer while its text is still arriving. */
export const OUTPUTTING = '输出中'
/** Before any answer text (#576). The seconds are how long this turn has already waited. */
/** Refused because the previous question is still being answered (#1331); the panel adds a stop button under it. */
export const BUSY_NOTICE = '夹夹还在回答上一句，可以点停止后马上问'
/** The daily limit is spent. The clock is Beijing midnight, the same reset as the quota (#1632). */
export const QUOTA_NOTICE = '今天的网页夹夹次数已用完，北京时间零点重置。'
/** Shown while the IP limiter is holding the next question. `seconds` is Retry-After. */
export function rateLimitText(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return '问得太快了，请稍后再问。'
  return `问得太快了，${Math.ceil(seconds)} 秒后再问。`
}
/** A positive Retry-After delta, capped so a bad header cannot hold the box for hours. HTTP-date is not used: the limiter sends seconds. */
export function retryAfterSeconds(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  if (!Number.isFinite(n) || n <= 0) return undefined
  return Math.min(3600, Math.ceil(n))
}
/** The daily limit is the only refusal that closes the composer. A rate limit only asks for a wait (#1632). */
export const sendBlocked = (notice: { kind: string } | null | undefined) => notice?.kind === 'quota'

export const STOP_PATH = '/api/agent/stop'

/**
 * #1331: tell the server to stop this asker's running turn and free their lock. Aborting the fetch is not enough
 * when the Worker has already lost the request. `turnId` is the id this browser made for the question; a signed-in
 * account may stop without one (the busy notice after a refresh or from another tab), a visitor may not: visitors
 * share an IP-keyed lock, so only the id tells their turn from the next visitor's. Never throws; the answer is whether the server confirmed.
 */
export async function stopServerTurn(turnId: string | null | undefined, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(STOP_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(turnId ? { turnId } : {}), keepalive: true })
    return res.ok
  } catch { return false }
}

/** On refresh or leaving the page: a beacon survives the unload, so the lock is freed now instead of at its expiry. */
export function stopOnLeave(turnId: string | null | undefined, beacon: ((url: string, data?: BodyInit | null) => boolean) | undefined = typeof navigator !== 'undefined' ? navigator.sendBeacon?.bind(navigator) : undefined): boolean {
  try { return beacon ? beacon(STOP_PATH, new Blob([JSON.stringify(turnId ? { turnId } : {})], { type: 'text/plain' })) : false } catch { return false }
}

/** What Enter does with a question typed while 夹夹 is still answering: replace the running one (default) or wait, one at most. */
export type NextChoice = 'replace' | 'queue'
export function nextAction(busy: boolean, queued: boolean, choice: NextChoice): 'send' | 'replace' | 'queue' | 'queue-full' {
  if (!busy) return 'send'
  if (choice === 'replace') return 'replace'
  return queued ? 'queue-full' : 'queue'
}

export const THINKING = '夹夹正在思考…'
/** The public lookup, once a tool call starts. Not the tool name or its arguments. */
export const SEARCHING = '正在查资料'
/** The model stopped on its own deadline, which is not the asker pressing stop. */
export const TIMED_OUT = '想太久了，这次没有答完。'

export function waitLabel(phase: WaitPhase, elapsedMs: number): string {
  if (phase === 'search') return SEARCHING
  const seconds = Math.floor(Math.max(0, elapsedMs) / 1000)
  return seconds >= 1 ? `${THINKING} ${seconds} 秒` : THINKING
}

/** A refusal before any output is plain JSON; turn it into what the panel shows instead of an answer. */
export function refusal(status: number, body: { error?: unknown; code?: unknown; retryAfter?: unknown } | null, retryAfterHeader?: unknown): AgentNotice {
  const said = typeof body?.error === 'string' && body.error.trim() ? body.error.trim() : ''
  // A visitor who used the free question: 401, or 429 once the daily guest limits are reached.
  if (body?.code === 'login' && status !== 401) return { kind: 'login', text: said || '登录后就能接着问夹夹。' }
  if (status === 401) return { kind: 'login', text: body?.code === 'login' ? '访客可以先免费问一次。登录后就能接着问，还能追问。' : '登录后就能问夹夹。' }
  if (status === 403) return { kind: 'blocked', text: said || '暂时不能在网页上问夹夹。' }
  if (status === 404) return body?.code === 'not_found' ? { kind: 'gone', text: '这个对话已经不在了，接下来会开一个新对话。' } : { kind: 'off', text: '网页夹夹还没开放，先看看已经整理好的答案吧。' }
  // #1632: quota, busy and the IP limiter are all 429. Only `quota` is the daily limit.
  if (status === 429) {
    if (body?.code === 'busy') return { kind: 'busy', text: BUSY_NOTICE }
    if (body?.code === 'quota') return { kind: 'quota', text: QUOTA_NOTICE }
    const seconds = retryAfterSeconds(retryAfterHeader) ?? retryAfterSeconds(body?.retryAfter)
    return { kind: 'rate_limited', text: rateLimitText(seconds), ...(seconds !== undefined ? { retryAfter: seconds } : {}) }
  }
  if (status === 400) return { kind: 'invalid', text: said || `问题不能为空，也不能超过 ${MAX_MESSAGE} 字。` }
  if (body?.code === 'timeout' || status === 504) return { kind: 'failed', text: said || TIMED_OUT }
  return { kind: 'failed', text: '夹夹暂时没有回答，稍后再试。' }
}

const KIND_LABEL: Record<AgentContextKind, string> = { entry: '答案', topic: '专题', qa: '原始讨论', interview: '面经', report: '周报' }
export const contextLabel = (context: AgentContext) => `${KIND_LABEL[context.kind]}《${context.title}》`

/** A site-search result sent with a question from /search (#731). */
export type SearchSourceRef = { kind: 'entry' | 'qa'; id: string }

/** One question: into `threadId`, or a new thread when it is absent. The page goes along as `context`
 * (#271); a new thread started from a Q&A or an entry keeps it as its starting point (#296).
 * `sources` (#731) are the search results the reader saw; an empty array still marks the question
 * as coming from search, so an answer without knowledge-base sources says so. */
export async function streamChat(text: string, at: { context?: AgentContext | null; threadId?: string | null; sources?: SearchSourceRef[] | null; turnId?: string }, signal: AbortSignal, onText: (text: string, phase: WaitPhase | null) => void, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Promise<ChatOutcome> {
  const { context, threadId, sources, turnId: ownTurnId } = at
  const started = now()
  const elapsed = () => Math.max(0, Math.round(now() - started))
  let res: Response
  try {
    res = await fetchImpl('/api/agent/chat', {
      method: 'POST', credentials: 'same-origin', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, ...(ownTurnId && { turnId: ownTurnId }), ...(threadId && { threadId }), ...(context && { context: { kind: context.kind, id: context.id } }), ...(sources && { sources: sources.map(s => ({ kind: s.kind, id: s.id })) }) }),
    })
  } catch {
    return signal.aborted ? { status: 'stopped', text: '' } : { status: 'refused', text: '', notice: { kind: 'failed', text: '网络连接失败，检查一下网络再试。' } }
  }
  if (!res.ok || !res.body || !(res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const body = await res.json().catch(() => null)
    const status = res.ok ? 502 : res.status
    return { status: 'refused', text: '', notice: refusal(status, body, res.headers.get('retry-after')), ...(status === 429 ? { httpStatus: 429 as const } : {}) }
  }
  const reader = res.body.getReader(), decoder = new TextDecoder(), parse = sseParser()
  let shown = '', retrieved: number | undefined, firstTokenMs: number | undefined, phase: WaitPhase = 'thinking'
  const finish = (status: 'done' | 'stopped' | 'failed'): ChatOutcome => {
    const totalMs = elapsed()
    return {
      status, text: shown,
      ...(retrieved !== undefined && { retrieved }),
      ...(status === 'done' && { firstTokenMs: firstTokenMs ?? totalMs, totalMs }),
    }
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      for (const ev of parse(decoder.decode(value, { stream: true }))) {
        const step = applyEvent(shown, ev)
        if (step.retrieved !== undefined) retrieved = step.retrieved
        if (step.phase) phase = step.phase
        // A retry clears the draft answer and the lookup hint; the wait starts again as thinking.
        const cleared = ev.event === 'replace' && step.text === ''
        if (cleared) phase = 'thinking'
        const textChanged = step.text !== shown
        if (textChanged) {
          shown = step.text
          // First answer text only. A thinking or search hint is not a token.
          if (firstTokenMs === undefined && shown) firstTokenMs = elapsed()
        }
        if (textChanged || step.phase || cleared) onText(shown, shown ? null : phase)
        if (step.status !== 'streaming') return { ...finish(step.status), ...(step.reason ? { reason: step.reason } : {}), ...(step.remaining !== undefined && { remaining: step.remaining }), ...(step.threadId && { threadId: step.threadId }), ...(step.turnId && { turnId: step.turnId }), ...(step.fixed && { fixed: true as const }), ...(step.provider && { provider: step.provider }) }
      }
    }
  } catch {
    return { status: signal.aborted ? 'stopped' : 'failed', text: shown, ...(retrieved !== undefined && { retrieved }) }
  }
  // The stream closed without `done`: the answer was cut off.
  return { status: signal.aborted ? 'stopped' : 'failed', text: shown, ...(retrieved !== undefined && { retrieved }) }
}

export type Starter = { label: string; prompt: string }
/** Starters for the panel and the "问夹夹" chips on a page: a short label and the question it fills in.
 * Some prompts end open so the reader adds their own case before sending. */
export function suggestions(context: AgentContext | null): Starter[] {
  const s = (label: string, prompt: string) => ({ label, prompt })
  if (!context) return [s('从哪里开始学 agent', '我想学做 agent，应该从哪里开始？'), s('最近大家在问什么', '最近大家在问什么？挑几个值得看的'), s('coding agent 怎么选', '公开问答库里关于 coding agent 怎么选的问答有哪些？帮我挑几条值得看的')]
  const t = context.title
  switch (context.kind) {
    case 'entry': return [s('展开讲讲', `展开讲讲《${t}》，最好举个具体的例子`), s('适合我的情况吗', `《${t}》适合我的情况吗？我的情况是：`), s('整理成我的笔记', `把《${t}》和相关答案整理成一份我的学习笔记`)]
    case 'topic': return [s('给我排个学习顺序', `我想系统学「${t}」，按这里的答案给我排一个学习顺序`), s('先读哪几条', `「${t}」里哪几条最值得先读？`)]
    case 'interview': return [s('哪些题最值得准备', '这篇面经里哪些题最值得准备？给我答题思路'), s('模拟面试我', '用这篇面经的题目模拟面试我，一次问一道')]
    case 'report': return [s('挑三条值得看的', '这期周报里哪些讨论最值得看？帮我挑三条')]
    case 'qa': return [s('接着这个问题问', '接着这个问题，我想追问：'), s('现在还成立吗', '这个回答里的结论现在还成立吗？')]
  }
}

/** Remaining captured when the question is sent. `null` when there is nothing to spend. */
export function quotaHeldOnSend(server: AgentQuota | null): number | null {
  if (!server || server.remaining <= 0) return null
  return server.remaining - 1
}

/**
 * Quota line while a question is in flight. `held` is {@link quotaHeldOnSend}.
 * Once the server remaining has caught up, the server value wins.
 * A refusal passes `held: null` and the previous count comes back.
 */
export function shownQuota(server: AgentQuota | null, held: number | null): AgentQuota | null {
  if (!server || held === null || server.remaining <= held) return server
  return { ...server, remaining: held }
}

/** The quota line under the composer. */
export function quotaNote(quota: AgentQuota | null): string {
  if (!quota) return '只查群里公开的内容，回答带出处'
  if (quota.tier === 'guest') return quota.remaining > 0 ? '访客可以先免费问 1 次 · 只查公开内容' : '登录后每天都能问 · 只查公开内容'
  return `今天还能问 ${quota.remaining} 次 · 只查公开内容`
}
