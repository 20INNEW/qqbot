import { beijingTime } from './present.ts'

/** Which groups /search shows (#567): 答案 / 原始讨论 / 面经. 精华 left the visitor site (#905): the API still returns
 * that field until #906 and the page
 * ignores it. A group with no hits is left out entirely. The page is empty only after every
 * group has settled at zero. A count that is still unknown (`null`) is not zero, so the empty
 * state does not flash. */

export const SEARCH_GROUPS = ['entries', 'qa', 'interviews'] as const
export type SearchGroup = (typeof SEARCH_GROUPS)[number]
export type SearchTotals = Record<SearchGroup, number | null>

/** How many rows a non-entry group shows before linking to that catalog. */
export const SEARCH_PREVIEW = 5

export function visibleSearchGroups(totals: SearchTotals): SearchGroup[] {
  return SEARCH_GROUPS.filter(group => {
    const count = totals[group]
    return typeof count === 'number' && count > 0
  })
}

export function searchIsEmpty(totals: SearchTotals): boolean {
  return SEARCH_GROUPS.every(group => totals[group] === 0)
}

const MORE: Partial<Record<SearchGroup, string>> = {
  qa: '/discussions',
  interviews: '/interviews',
}

/** Link to the rest of a capped group. Entries use their own pager. */
export function searchGroupMore(group: SearchGroup, q: string, total: number, shown: number): string | null {
  const query = q.trim()
  if (!query || shown >= total) return null
  const path = MORE[group]
  if (!path) return null
  return `${path}?${new URLSearchParams({ q: query })}`
}

/** The 类型 radios only filter entries. Hide them when that group has no hits,
 * unless one is already selected so it can be cleared. */
export function showSearchTypeFilter(entryCount: number | null, typeChosen: boolean): boolean {
  return typeChosen || (typeof entryCount === 'number' && entryCount > 0)
}

/** Provenance line for a Q&A hit: who asked, when, and the topic folder when there is one. */
export function qaResultSource(item: { question: { speaker: string; t: string }; topic?: { name: string } | null }): string {
  const who = `${item.question.speaker} · ${beijingTime(item.question.t)}`
  return item.topic?.name ? `来源 · ${who} · ${item.topic.name}` : `来源 · ${who}`
}

/** Provenance for a 面经 hit: company, role, round and date. A blank record is still a submission. */
export function interviewResultSource(item: { company: string; role: string; round: string; date: string }): string {
  const place = [item.company, item.role, item.round, item.date].map(part => part.trim()).filter(Boolean).join(' · ')
  return place ? `来源 · ${place}` : '来源 · 群友投稿'
}

/** Heading for a 面经 hit. Missing titles fall back to the company line, then a generic label. */
export function interviewResultTitle(item: { title: string; company: string; role: string; round: string }): string {
  const title = item.title.trim()
  if (title) return title
  const place = [item.company, item.role, item.round].map(part => part.trim()).filter(Boolean).join(' · ')
  return place || '面试经历'
}

/** One-line body: the question that contains the query, otherwise the first question or experience. */
export function interviewResultSummary(item: { questions: readonly string[]; experience?: readonly string[] }, q: string): string {
  const questions = item.questions.map(text => text.trim()).filter(Boolean)
  const needle = q.trim().toLowerCase()
  const hit = needle ? questions.find(text => text.toLowerCase().includes(needle)) : undefined
  return hit || questions[0] || (item.experience ?? []).map(text => text.trim()).find(Boolean) || ''
}
