// Suggestions under the search box: the visitor's recent searches (kept in this browser only) and
// topic names, filtered by what has been typed.
export type Suggestion = { kind: 'recent' | 'topic'; text: string }
const RECENT_MAX = 6

export function pushRecent(list: string[], q: string): string[] {
  const text = q.trim()
  if (!text) return list
  return [text, ...list.filter(x => x.toLowerCase() !== text.toLowerCase())].slice(0, RECENT_MAX)
}

export function suggestionsFor(draft: string, pool: { recent: string[]; topics: string[] }): Suggestion[] {
  const needle = draft.trim().toLowerCase()
  const match = (text: string) => !needle || text.toLowerCase().includes(needle)
  return [
    ...pool.recent.filter(match).map(text => ({ kind: 'recent' as const, text })),
    ...pool.topics.filter(match).map(text => ({ kind: 'topic' as const, text })),
  ]
}

const KEY = 'qqbot.recentSearches'
export function readRecent(): string[] {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string').slice(0, RECENT_MAX) : [] } catch { return [] }
}
export function saveRecent(q: string): string[] {
  const next = pushRecent(readRecent(), q)
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* storage blocked */ }
  return next
}
export function clearRecent() { try { localStorage.removeItem(KEY) } catch { /* storage blocked */ } }
