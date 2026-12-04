// 有用/没用 under a 问夹夹 answer, stored on the server (#1204). Pure, so it is unit-tested; AgentPanel.tsx draws it.
// The server keeps one choice per answer and visitor; the vote can change once.
import { applyAnswerFeedback, type AnswerFeedbackSelection, type FeedbackReason } from './analytics.ts'

export const FEEDBACK_PATH = '/api/agent/feedback'
export const MAX_LOOKUP = 40
export type StoredFeedback = { vote: 'up' | 'down'; reason: ReasonCode | null; locked: boolean }
export type ReasonCode = 'inaccurate' | 'off_target' | 'slow' | 'other'
export type FeedbackSave = { vote: 'up' } | { vote: 'down'; reason: ReasonCode }

const CODE: Record<FeedbackReason, ReasonCode> = { 不准确: 'inaccurate', 没回答问题: 'off_target', 太慢: 'slow', 其他: 'other' }
const LABEL = Object.fromEntries(Object.entries(CODE).map(([label, code]) => [code, label])) as Record<ReasonCode, FeedbackReason>
const TURN_ID = /^[A-Za-z0-9_-]{8,80}$/
/** Only an id the server issued can be voted on; the panel's own message ids are not. */
export const canVote = (turnId: string | undefined): turnId is string => !!turnId && TURN_ID.test(turnId)

export const selectionOf = (stored: StoredFeedback | null | undefined): AnswerFeedbackSelection =>
  !stored ? { vote: null, reason: null } : stored.vote === 'up' ? { vote: '赞', reason: null } : { vote: '踩', reason: stored.reason ? LABEL[stored.reason] : null }

/** One click. A stored choice is not cleared by clicking it again. After the one change the other vote is closed.
 * `save` is set when the choice is complete (a like, or a dislike with its reason). */
export function chooseStored(current: AnswerFeedbackSelection, action: '赞' | '踩' | FeedbackReason, locked: boolean): { selection: AnswerFeedbackSelection; save: FeedbackSave | null; event: ReturnType<typeof applyAnswerFeedback>['event'] } {
  const same = action === current.vote || action === current.reason
  const otherVote = (action === '赞' || action === '踩') && current.vote !== null && action !== current.vote
  if (same || (locked && otherVote)) return { selection: current, save: null, event: null }
  const next = applyAnswerFeedback(current, action)
  const save: FeedbackSave | null = next.event ? (next.event.vote === '赞' ? { vote: 'up' } : { vote: 'down', reason: CODE[next.event.reason] }) : null
  return { selection: next.selection, save, event: next.event }
}

const asStored = (value: unknown): StoredFeedback | null => {
  const v = value as Partial<StoredFeedback> | null
  if (!v || (v.vote !== 'up' && v.vote !== 'down')) return null
  return { vote: v.vote, reason: v.reason && v.reason in LABEL ? v.reason : null, locked: v.locked === true }
}

export type SaveOutcome = { status: 'saved' | 'locked'; stored: StoredFeedback } | { status: 'unavailable' }

export async function saveFeedback(turnId: string, save: FeedbackSave, fetchImpl: typeof fetch = fetch): Promise<SaveOutcome> {
  try {
    const res = await fetchImpl(FEEDBACK_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ turnId, ...save }) })
    const stored = asStored(await res.json().catch(() => null))
    if (res.ok && stored) return { status: 'saved', stored }
    if (res.status === 409 && stored) return { status: 'locked', stored }
  } catch { /* offline, or the web agent is off: the choice stays on this screen only */ }
  return { status: 'unavailable' }
}

/** Answers on screen ask for their own choice in the same tick; one GET covers up to MAX_LOOKUP of them. */
export function voteLoader(fetchImpl: typeof fetch = fetch) {
  let pending = new Map<string, Array<(value: StoredFeedback | null) => void>>()
  const flush = async () => {
    const batch = pending
    pending = new Map()
    const ids = [...batch.keys()]
    for (let i = 0; i < ids.length; i += MAX_LOOKUP) {
      const part = ids.slice(i, i + MAX_LOOKUP)
      let items: Record<string, unknown> = {}
      try {
        const res = await fetchImpl(`${FEEDBACK_PATH}?turns=${part.map(encodeURIComponent).join(',')}`, { credentials: 'same-origin' })
        const body = await res.json().catch(() => null) as { items?: Record<string, unknown> } | null
        if (res.ok && body?.items && typeof body.items === 'object') items = body.items
      } catch { /* no stored choice to show */ }
      for (const id of part) for (const done of batch.get(id)!) done(asStored(items[id]))
    }
  }
  return (turnId: string) => new Promise<StoredFeedback | null>(resolve => {
    const waiting = pending.get(turnId)
    if (waiting) waiting.push(resolve)
    else { pending.set(turnId, [resolve]); if (pending.size === 1) queueMicrotask(() => { void flush() }) }
  })
}
export const loadVote = voteLoader()

// A complaint names the answer or says it plainly. Bare 「为什么」 and 「没用」 followed by an object are ordinary words
// (「为什么叫 Claude Code？」「为什么你们叫夹夹」「我没用过它」「你没用 Docker 吗」, #1489), so:
//  - 「没用」 counts alone (「没用」「完全没用」) or about the answer or the bot (「你说的没用」「这个回答没用」「你没用」), and only when it ends
//    the sentence (end of text or punctuation): 「没用 Docker」「没用过」「没用到」 go on with an object;
//  - 「为什么」 counts when it goes on to blame 你 or the answer for something (「为什么你只讲了一半」「为什么回答这么短」).
const STOP = '(?=[，。！!？?,.、…~]|$)'
const AFTER = '(?:了|啊|吧|呢|的)?'
const DEGREE = '(?:完全|真的?|也|太|很|根本|都)?'
const ABOUT = '(?:你说的|你讲的|你的回答|你的答案|这个回答|这个答案|回答|答案|这个|这|你们|你|它)'
const USELESS = `(?:^|${ABOUT})${DEGREE}没(?:有)?用${AFTER}${STOP}`
const WHY = '为什么(?:你(?:只|总|老|又|还|没|不|都|的回答|的答案|的介绍)|(?:这个)?(?:回答|答案)(?:这么|那么|总|老|又|还|只|都|不|没))'
const DISSATISFIED = new RegExp(`${WHY}|不对|不是这个|没回答|没答到|答非所问|没帮上|${USELESS}|没什么用|没啥用|不准|错了|不满意|戛然而止|只基于`)
/** A follow-up that plainly complains about the last answer (#1464): 「为什么你…」「不对」「没回答」「没用」. */
export const isDissatisfied = (text: string) => DISSATISFIED.test(text.trim())

type NudgeMessage = { id: string; role: 'user' | 'agent'; state: string; trackId?: string; example?: string; nudge?: boolean }
/** The answer to hint under, when `question` is sent into `thread`: the last message is a finished, saved answer, the
 * question complains, and no answer in this conversation was hinted yet (one hint per conversation). */
export function nudgeTarget(thread: readonly NudgeMessage[], question: string): string | null {
  const last = thread.at(-1)
  if (!last || last.role !== 'agent' || last.state !== 'done' || !canVote(last.trackId) || last.example) return null
  if (thread.some(m => m.nudge) || !isDissatisfied(question)) return null
  return last.id
}
