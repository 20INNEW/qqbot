// 「让夹夹回答」 under the /search results (#731). Pure rules; the card is SearchAsk.tsx.
import type { AgentQuota, SearchSourceRef } from './agent.ts'

/** How many search results go along with the question. The server takes no more than this. */
export const SEARCH_ASK_SOURCES = 5

/** The first results the reader sees: entries, then Q&A, in page order, at most {@link SEARCH_ASK_SOURCES}. 精华 and 面经 are not sent. */
export function searchAskSources(entries: readonly { id: string }[], qa: readonly { id: string; kind?: string }[]): SearchSourceRef[] {
  const refs: SearchSourceRef[] = [
    ...entries.map(e => ({ kind: 'entry' as const, id: e.id })),
    ...qa.filter(c => c.kind === undefined || c.kind === 'qa').map(c => ({ kind: 'qa' as const, id: c.id })),
  ]
  return refs.slice(0, SEARCH_ASK_SOURCES)
}

/**
 * What the card shows before anything is asked.
 * - `collapsed`: there are results; one line and a button.
 * - `auto`: nothing found (or `?ask=1`) and signed in, so the answer starts by itself.
 * - `offer`: nothing found and a visitor with the free question left; it starts on a click, since it spends that one question.
 * - `login`: a visitor whose free question is used up.
 * `null` while the results or the quota are still loading.
 */
export type SearchAskMode = 'collapsed' | 'auto' | 'offer' | 'login'
export function searchAskMode(input: { settled: boolean; empty: boolean; forced: boolean; signedIn: boolean; quota: AgentQuota | null }): SearchAskMode | null {
  const { settled, empty, forced, signedIn, quota } = input
  if (!settled || !quota) return null
  if (!empty && !forced) return 'collapsed'
  if (signedIn && quota.tier === 'account') return 'auto'
  return quota.remaining > 0 ? 'offer' : 'login'
}

const ASKED = 'qqbot.searchAsked'
const askedHere = new Set<string>()
/** Starts by itself once per query in this tab. Going back to the same results does not spend another
 * question. Blocked storage falls back to this page load. */
export function claimAutoAsk(q: string, storage: () => Storage = () => sessionStorage): boolean {
  const key = q.trim()
  if (!key || askedHere.has(key)) return false
  askedHere.add(key)
  try {
    const seen = JSON.parse(storage().getItem(ASKED) ?? '[]') as unknown
    const list = Array.isArray(seen) ? seen.filter((s): s is string => typeof s === 'string') : []
    if (list.includes(key)) return false
    storage().setItem(ASKED, JSON.stringify([...list, key].slice(-50)))
    return true
  } catch { return true }
}

/** The question sent for a search. The query is the question; nothing is added around it. */
export const searchAskQuestion = (q: string) => q.trim()

/** /search with the answer started even when there are results (the palette's 「让夹夹回答」). */
export const searchAskHref = (q: string) => `/search?${new URLSearchParams({ q: q.trim().slice(0, 120), ask: '1' })}`
