// The signed-in workspace (#226) on the workspace API (#221): "我的问答" and what changed since the
// last visit. Pure presentation rules, so they are unit-tested.
import type { GroupReport, PublicEntry } from '../types.ts'
import { sameOriginPath } from './links.ts'
import { excerpt } from './present.ts'

export type QuestionStatus = 'entry' | 'public' | 'private_group' | 'only_you'
export type Withdrawal = 'pending' | 'rejected' | null
export type MyQuestion = { id: string; t: string; source: 'group' | 'private' | 'web'; question: string; answer?: string; status: QuestionStatus; url?: string; threadId?: string; withdrawal?: Withdrawal }
export type QuestionSource = MyQuestion['source']
/** `total` follows the source filter; `sources` counts every source regardless. */
export type MyQuestions = { member: boolean; items: MyQuestion[]; total: number; page: number; pageSize: number; sources?: Partial<Record<QuestionSource, number>> }
export type Updates = { since: string; newEntries: PublicEntry[]; updatedEntries: PublicEntry[]; latestWeekly: GroupReport | null }

/** Who can see it, in the reader's words, with the tint the chip uses. */
const STATUS: Record<QuestionStatus, { label: string; tone: string }> = {
  entry: { label: '已整理成答案', tone: 'bg-chip-method text-chip-method-ink' },
  public: { label: '已公开', tone: 'bg-sky-soft text-foreground' },
  private_group: { label: '还没公开 · 只有你能看到', tone: 'bg-secondary text-muted-foreground' },
  only_you: { label: '私聊 · 只有你能看到', tone: 'bg-secondary text-muted-foreground' },
}
export const statusOf = (status: QuestionStatus) => STATUS[status] ?? STATUS.only_you
export const sourceLabel = (q: Pick<MyQuestion, 'source'>) => q.source === 'group' ? 'QQ 群' : q.source === 'private' ? 'QQ 私聊' : '网页'
/** 我的问答 by source (#226): only worth showing when questions come from more than one place. */
export function sourceFilters(sources: MyQuestions['sources']): { key: QuestionSource | ''; label: string; count: number }[] {
  const present = (['group', 'private', 'web'] as const).map(source => ({ key: source, label: sourceLabel({ source }), count: sources?.[source] ?? 0 })).filter(s => s.count > 0)
  return present.length < 2 ? [] : [{ key: '', label: '全部', count: present.reduce((n, s) => n + s.count, 0) }, ...present]
}
export const questionsUrl = (page: number, source: QuestionSource | '' = '') => `/api/workspace/questions?${new URLSearchParams({ page: String(page), ...(source && { source }) })}`
/** Where a question opens: its entry or public Q&A on this site; private ones expand in place. */
export const questionHref = (q: Pick<MyQuestion, 'url'>, origin: string) => q.url ? sameOriginPath(q.url, origin) : null
/** "3 个新条目，2 个更新" — empty when nothing changed. */
export function updatesNote(u: Pick<Updates, 'newEntries' | 'updatedEntries'>) {
  return [u.newEntries.length && `${u.newEntries.length} 条新答案`, u.updatedEntries.length && `${u.updatedEntries.length} 个更新`].filter(Boolean).join('，')
}
/** Ask 夹夹 again about an earlier question. Memory is shared on the server, so 夹夹 has the context;
 * the quote is for the reader. Until threads exist (#245), this is how a conversation continues. */
export const followUpPrompt = (q: Pick<MyQuestion, 'question'>) => `接着我之前问的「${excerpt(q.question, 40)}」，我想再问：`

/** Where "接着问" goes (#296): a web question back into its thread, a QQ private one into the "qq"
 * thread; anything else (a group question not public yet) starts a new thread with a quote. With QQ
 * private chat off (#901) the "qq" thread is read-only, so a private question is quoted too. */
export function followUpTarget(q: Pick<MyQuestion, 'source' | 'question' | 'threadId'>, qqPrivateOff = false): { thread: { id: string; title: string } } | { prompt: string } {
  if (q.source === 'web' && q.threadId) return { thread: { id: q.threadId, title: excerpt(q.question, 30) } }
  if (q.source === 'private' && !qqPrivateOff) return { thread: { id: 'qq', title: 'QQ 私聊' } }
  return { prompt: followUpPrompt(q) }
}
/** 我的问答 for a member. With QQ private chat off (#901) it names only the group and the web. */
export const myQuestionsNote = (all: number, qqPrivateOff = false) => `你在群里${qqPrivateOff ? '和网页上' : '、私聊和网页上'}问过夹夹的问题${all ? `，共 ${all} 个` : ''}`
export const noQuestionsYet = (qqPrivateOff = false) => `还没有记录。你在群里或${qqPrivateOff ? '网页上' : '私聊'}问夹夹的问题会出现在这里。`

/** #228: a member may ask to withdraw their own group question while it is public (alone or in an
 * entry), once; the admin decides. */
export const canWithdraw = (q: Pick<MyQuestion, 'source' | 'status' | 'withdrawal'>) => q.source === 'group' && (q.status === 'public' || q.status === 'entry') && !q.withdrawal
export const withdrawalLabel = (w: Withdrawal | undefined) => w === 'pending' ? '已申请撤回' : w === 'rejected' ? '撤回申请未通过' : null
