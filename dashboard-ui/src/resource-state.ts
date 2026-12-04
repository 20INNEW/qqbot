import { isTransient, type ApiError } from './api.ts'

/** Last settled result for one request key (the full request URL = its scope).
 * Views only read a state whose key equals the current key, so data from another
 * tab, query, filter, page or identity can never be shown as current. */
export type Resource<T> = { key: string; data?: T; error?: ApiError; refreshError?: ApiError }
export type Outcome<T> = { data: T } | { error: ApiError }

export function settle<T>(previous: Resource<T> | undefined, key: string, outcome: Outcome<T>): Resource<T> {
  if ('data' in outcome) return { key, data: outcome.data }
  // A same-scope refresh that failed transiently keeps the last good data and reports it.
  if (previous?.key === key && previous.data !== undefined && isTransient(outcome.error)) return { key, data: previous.data, refreshError: outcome.error }
  return { key, error: outcome.error }
}

export function current<T>(state: Resource<T> | undefined, key: string | null) {
  const match = key !== null && state?.key === key ? state : undefined
  return { data: match?.data, error: match?.error, refreshError: match?.refreshError, loading: key !== null && !match }
}

// Last good public responses for this tab, so a page reached by in-app navigation (or going back)
// shows at once while it is fetched again. Only public, cookie-free GETs are kept, in memory only;
// every mount revalidates, so a withdrawn item disappears as soon as the refetch lands.
const PUBLIC_CACHE_SIZE = 200
const publicCache = new Map<string, unknown>()
export function rememberPublic(url: string, data: unknown) {
  publicCache.delete(url)
  publicCache.set(url, data)
  if (publicCache.size > PUBLIC_CACHE_SIZE) publicCache.delete(publicCache.keys().next().value!)
}
export const forgetPublic = () => publicCache.clear()

type View<T> = ReturnType<typeof current<T>>
/** While a URL is still loading, show its cached response instead of a skeleton. */
export function cachedView<T>(view: View<T>, url: string | null): View<T> {
  if (!view.loading || url === null || !publicCache.has(url)) return view
  return { ...view, data: publicCache.get(url) as T, loading: false }
}

/** For lists whose filters change the URL: while the new URL loads, keep showing the last results
 * (marked pending) instead of a skeleton, so the page does not collapse and re-flow. */
export function keptView<T>(view: View<T>, state: Resource<T> | undefined): View<T> & { pending: boolean } {
  if (!view.loading || state?.data === undefined) return { ...view, pending: false }
  return { ...view, data: state.data, loading: false, pending: true }
}
