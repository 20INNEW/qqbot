// Admin review queues (#228) over the entries admin API (#218, #219, #220); pure, unit-tested.
import type { EntryType } from '../types.ts'

export type EntryStatus = 'draft' | 'published' | 'hidden'
type EntryFields = {
  id: string; title: string; conclusion: string; points: string[]; type: EntryType
  discussion: { sides: { label: string; reasons: string[] }[]; consensus: string } | null
  topicId: string | null; step: number | null; asOf: string; mayExpire: boolean; sourceIds: string[]; relatedIds: string[]
}
/** Automatic checks computed by the server (src/entries/checks.ts). */
export type CheckKind = 'privacy' | 'sources' | 'asker' | 'timeliness'
export type EntryCheck = { kind: CheckKind; ok: boolean; note: string }
export const CHECK_LABEL: Record<CheckKind, string> = { privacy: '隐私', sources: '来源公开', asker: '对提问人说的话', timeliness: '时效' }
/** GET /api/entries: the stored entry, plus a pending update when a published entry was revised; each with its checks. */
export type AdminEntry = EntryFields & {
  status: EntryStatus; featured: boolean; createdAt: string; updatedAt: string; revisions: { at: string; summary: string }[]
  /** How it was last published (#729); older servers send nothing. */
  publishMethod?: 'auto' | 'manual'
  checks?: EntryCheck[]
  pending: { input: EntryFields; summary: string; at: string; checks?: EntryCheck[] } | null
}
/** GET /api/entries/picks */
export type Nomination = { entryId: string; reason: string; nominatedAt: string; decision: 'confirmed' | 'rejected' | null; decidedAt: string | null; entry: AdminEntry | null }

/** GET /api/withdrawals: a member's request to withdraw their public group Q&A. */
export type WithdrawalRequest = {
  id: string; questionId: string; reason: string | null; createdAt: string; public: boolean
  qa: { question: { id: string; t: string; speaker: string; text: string }; answer: { id: string; t: string; speaker: string; text: string } } | null
}

export type QueueKind = 'draft' | 'update' | 'pick'
export type QueueItem = { key: string; kind: QueueKind; entry: AdminEntry; at: string; reason?: string }
/** 已发布 / 已隐藏 (#729): paged lists to take an entry down or put it back. */
export type ListKind = 'published' | 'hidden'
export type Tab = QueueKind | 'withdrawal' | ListKind
export const QUEUE_LABEL: Record<Tab, string> = { draft: '新条目', update: '条目更新', pick: '精选提名', withdrawal: '撤回申请', published: '已发布', hidden: '已隐藏' }

/** The update queue asks the server for published entries with a pending update only, not the whole table. */
export const UPDATES_URL = '/api/entries?status=published&pending=1'
export const LIST_PAGE_SIZE = 20
/** GET /api/entries for one page of a list; `q` searches titles. */
export function listUrl(kind: ListKind, q: string, page: number): string {
  const params = new URLSearchParams({ status: kind })
  if (q.trim()) params.set('q', q.trim())
  params.set('page', String(page))
  params.set('pageSize', String(LIST_PAGE_SIZE))
  return `/api/entries?${params}`
}
export const PUBLISH_METHOD_LABEL = { auto: '自动发布', manual: '人工发布' } as const

const newest = (a: QueueItem, b: QueueItem) => b.at.localeCompare(a.at)

/** New drafts, revisions waiting on published entries, and undecided pick nominations; newest first. */
export function buildQueues(drafts: AdminEntry[], published: AdminEntry[], picks: Nomination[]) {
  const queues: { kind: QueueKind; items: QueueItem[] }[] = [
    { kind: 'draft', items: drafts.map(e => ({ key: `draft:${e.id}`, kind: 'draft' as const, entry: e, at: e.updatedAt })).sort(newest) },
    { kind: 'update', items: published.filter(e => e.pending).map(e => ({ key: `update:${e.id}`, kind: 'update' as const, entry: e, at: e.pending!.at })).sort(newest) },
    { kind: 'pick', items: picks.filter(n => n.entry && n.decision === null).map(n => ({ key: `pick:${n.entryId}`, kind: 'pick' as const, entry: n.entry!, at: n.nominatedAt, reason: n.reason })).sort(newest) },
  ]
  return queues
}

/** Which item to show after the current one is decided: the next, else the previous, else none. */
export function nextKey(keys: string[], current: string): string | null {
  const at = keys.indexOf(current)
  if (at === -1) return keys[0] ?? null
  return keys[at + 1] ?? keys[at - 1] ?? null
}

/** 跳过: the next item without deciding, wrapping to the first; null when there is no other item. */
export function skipKey(keys: string[], current: string): string | null {
  const at = keys.indexOf(current)
  const next = keys[(at + 1) % keys.length]
  return next !== undefined && next !== current ? next : null
}

/** The fields shown (and checked) for an item: a pending update shows the proposed version. */
export const shownOf = (item: QueueItem): EntryFields => item.kind === 'update' && item.entry.pending ? { ...item.entry, ...item.entry.pending.input } : item.entry
export const checksOf = (item: QueueItem): EntryCheck[] => (item.kind === 'update' ? item.entry.pending?.checks : item.entry.checks) ?? []

// ── Edit before approving: a form draft, its problems, and the changed fields to send ──
/** Limits of src/entries/store.ts (ENTRY_LIMITS), counted in characters. */
export const LIMITS = { title: 80, conclusion: 300, points: 12, point: 300 } as const
export type EditDraft = { title: string; conclusion: string; points: string; type: EntryType; topicId: string; step: string; mayExpire: boolean }
type Edited = Partial<Pick<EntryFields, 'title' | 'conclusion' | 'points' | 'type' | 'topicId' | 'step' | 'mayExpire'>>

/** Points are edited one per line. */
export function draftOf(e: EntryFields): EditDraft {
  return { title: e.title, conclusion: e.conclusion, points: e.points.join('\n'), type: e.type, topicId: e.topicId ?? '', step: e.step == null ? '' : String(e.step), mayExpire: e.mayExpire }
}
const linesOf = (text: string) => text.split('\n').map(l => l.trim()).filter(Boolean)
const chars = (s: string) => [...s].length

/** What the server would refuse, in plain words; empty when the draft can be saved. */
export function editProblems(d: EditDraft, original: Pick<EntryFields, 'type'>): string[] {
  const out: string[] = []
  const title = d.title.trim(), conclusion = d.conclusion.trim(), points = linesOf(d.points)
  if (!title) out.push('标题不能为空')
  else if (chars(title) > LIMITS.title) out.push(`标题最多 ${LIMITS.title} 字`)
  if (!conclusion) out.push('结论不能为空')
  else if (chars(conclusion) > LIMITS.conclusion) out.push(`结论最多 ${LIMITS.conclusion} 字`)
  if (points.length > LIMITS.points) out.push(`要点最多 ${LIMITS.points} 条`)
  if (points.some(p => chars(p) > LIMITS.point)) out.push(`每条要点最多 ${LIMITS.point} 字`)
  if (d.type === 'discussion' && original.type !== 'discussion') out.push('改成讨论需要各方的理由，这里不能改')
  if (d.step && !d.topicId) out.push('先选专题再选步骤')
  return out
}

/** Only the fields that changed, trimmed, in the shape of POST /api/entries/edit. */
export function changedFields(original: EntryFields, d: EditDraft): Edited {
  const next: Edited = {
    title: d.title.trim(), conclusion: d.conclusion.trim(), points: linesOf(d.points), type: d.type,
    topicId: d.topicId || null, step: d.topicId && d.step !== '' ? Number(d.step) : null, mayExpire: d.mayExpire,
  }
  const same = (k: keyof Edited) => JSON.stringify(next[k]) === JSON.stringify(original[k] ?? null)
  return Object.fromEntries(Object.entries(next).filter(([k]) => !same(k as keyof Edited))) as Edited
}
