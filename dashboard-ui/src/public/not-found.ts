// The one 404 page (#1361). Pure rules; the page is NotFoundPage.tsx. The Worker answers an unknown
// address with the shell and a real 404 status (gateway/worker/index.js `serveStatic`).
import type { AnalyticsEvent } from './analytics.ts'
import { clip, isAdminFlag, redactQuery } from './analytics.ts'

export const NOT_FOUND_TITLE = '这里什么都没夹到'
export const NOT_FOUND_NOTE = '这个链接可能已经失效，或者里面的内容已经撤回。'
export const WITHDRAWN_TITLE = '这条内容已被撤回'
export const WITHDRAWN_NOTE = '提问人或管理员撤回了它，引用它的内容也一起下线了。'
export const NOT_FOUND_EVENT = '页面找不到'

/** Path segments that only name a kind of page, so they are not a search term. */
const KIND_SEGMENTS = new Set(['qa', 'a', 'topics', 'entries', 'discussions', 'interviews', 'reports', 'weekly', 'u', 'search', 'about', 'picks'])
const ID_LIKE = /^(?:[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)$/i
const MAX_WORDS = 6
const MAX_CHARS = 60

/** Words from a path to put in the question box: `/qa/abc123de-multi-agent-memory` is "multi agent memory".
 * Ids, numbers, and the page-kind prefix are dropped; an address, or five digits in a row, is redacted. */
export function pathKeywords(pathname: string): string {
  const words: string[] = []
  for (const segment of pathname.split('/')) {
    let decoded = segment
    try { decoded = decodeURIComponent(segment) } catch { /* keep the raw text */ }
    for (const part of decoded.split(/[\s\-_.+]+/)) {
      const word = part.trim()
      if (!word || KIND_SEGMENTS.has(word.toLowerCase()) || ID_LIKE.test(word) || /^[\p{P}\p{S}]+$/u.test(word)) continue
      words.push(word)
    }
  }
  const text = redactQuery(words.slice(0, MAX_WORDS).join(' '))
  return [...text].slice(0, MAX_CHARS).join('').trim()
}

/** Referrer without query or fragment, so an address the visitor came from carries no token. Empty for none. */
export function referrerPath(referrer: string): string {
  try {
    const url = new URL(referrer)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
    return `${url.origin}${url.pathname}`
  } catch { return '' }
}

/** One 404, with the path (no query, no fragment) and where the visitor came from. */
export function notFoundEvent(pathname: string, referrer: string, isAdmin?: unknown): AnalyticsEvent | null {
  if (pathname.startsWith('/admin')) return null
  return { name: NOT_FOUND_EVENT, data: { path: clip(redactQuery(pathname)), referrer: clip(redactQuery(referrerPath(referrer))), is_admin: isAdminFlag(isAdmin) } }
}

type Linkable = { id: string; path?: string; title: string }
/** At most `max` links to popular answers; empty when the list has none, and then the block is hidden. */
export function popularLinks(items: readonly Linkable[] | undefined, max = 4): Linkable[] {
  return (items ?? []).filter(item => item && typeof item.id === 'string' && typeof item.title === 'string' && item.title.trim()).slice(0, max)
}
