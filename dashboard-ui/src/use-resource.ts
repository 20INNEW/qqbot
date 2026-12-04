import { useCallback, useEffect, useRef, useState } from 'react'
import { api, toApiError, type ApiOptions } from './api'
import { rememberTopicCatalogFromUrl } from './public/topic-analytics.ts'
import { cachedView, current, keptView, rememberPublic, settle, type Resource } from './resource-state'
import { visibleRefresh } from './visible-refresh'

type Options<T> = ApiOptions<T> & { publicOnly?: boolean; revision?: number; onUnauthorized?: () => void; keep?: boolean; initialCache?: boolean }

/** Loads one URL independently (null disables it) with visible-tab refresh. Each run
 * has a generation; aborted or superseded responses are ignored, so a slow old
 * request can never overwrite a newer scope or a retry. */
/** `keep` shows the previous URL's results (with `pending`) while a new filter or page loads. */
export function useResource<T>(url: string | null, { publicOnly = false, revision = 0, validate, cache, onUnauthorized, keep = false, initialCache = true }: Options<T> = {}) {
  const [state, setState] = useState<Resource<T>>()
  const [busy, setBusy] = useState(false), [retries, setRetries] = useState(0)
  const latest = useRef({ validate, cache, onUnauthorized })
  useEffect(() => { latest.current = { validate, cache, onUnauthorized } })
  useEffect(() => {
    if (url === null) return
    let generation = 0, disposed = false
    const stop = visibleRefresh(async signal => {
      const run = ++generation
      const live = () => !disposed && run === generation && !signal.aborted
      setBusy(true)
      try {
        const data = await api<T>(url, undefined, signal, publicOnly, { validate: latest.current.validate, cache: latest.current.cache })
        if (live()) { if (publicOnly) rememberPublic(url, data); setState(previous => settle(previous, url, { data })) }
      } catch (e) {
        if (!live()) return
        const error = toApiError(e)
        setState(previous => settle(previous, url, { error }))
        if (error.kind === 'http' && error.status === 401) latest.current.onUnauthorized?.()
      } finally { if (!disposed && run === generation) setBusy(false) }
    })
    return () => { disposed = true; stop(); setBusy(false) }
  }, [url, publicOnly, revision, retries])
  const retry = useCallback(() => setRetries(n => n + 1), [])
  // Navigation decisions may require a fresh result rather than a previous mount's public cache.
  const view = current(state, url), shown = publicOnly && initialCache ? cachedView(view, url) : view
  const visible = keep ? keptView(shown, state) : { ...shown, pending: false }
  // The public topic list is the slug allowlist for topic events (#534). A pending view can
  // still be the previous URL's body, so only a settled response for this URL is remembered.
  if (url && visible.data !== undefined && !visible.pending) rememberTopicCatalogFromUrl(url, visible.data)
  return { ...visible, busy, retry }
}
