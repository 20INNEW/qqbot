// In-app navigation for the visitor site. Links stay plain <a href> (shareable, open in a new tab,
// work without JS); a plain click on a public page is turned into a history push so the header,
// fonts and cached data stay and the page swaps without a reload.
import { useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { parseRoute } from './route.ts'

type LinkClick = { href: string; target: string; download: boolean; button: number; modified: boolean }

/** The path to push for a click, or null to let the browser navigate. */
export function internalPath(click: LinkClick, origin: string): string | null {
  if (click.button !== 0 || click.modified || click.download || (click.target && click.target !== '_self')) return null
  let url: URL
  try { url = new URL(click.href, origin) } catch { return null }
  if (url.origin !== origin) return null
  if (parseRoute(url.pathname, url.search).page === 'notfound') return null
  return url.pathname + url.search + url.hash
}

const listeners = new Set<() => void>()
const notify = () => { for (const listener of listeners) listener() }
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  window.addEventListener('popstate', listener)
  return () => { listeners.delete(listener); window.removeEventListener('popstate', listener) }
}
const snapshot = () => location.pathname + location.search

/** The current path and query; re-renders on push and on back/forward. */
export const useLocationKey = () => useSyncExternalStore(subscribe, snapshot)

/** Push (or replace) a URL and render it at once. No page cross-fade: moving around the site happens
 * many times a visit, and any transition there reads as delay. */
export function navigate(path: string, { replace = false, scroll = true } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path)
  flushSync(notify)
  if (scroll) {
    const hash = path.includes('#') ? document.getElementById(decodeURIComponent(path.split('#')[1])) : null
    if (hash) hash.scrollIntoView()
    else { window.scrollTo(0, 0); document.querySelector('[data-scroll-root]')?.scrollTo(0, 0) }
  }
}

/** Document-level click handler for the visitor site. */
export function interceptClicks(event: MouseEvent) {
  if (event.defaultPrevented) return
  const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
  if (!anchor) return
  const path = internalPath({
    href: anchor.href, target: anchor.target, download: anchor.hasAttribute('download'), button: event.button,
    modified: event.metaKey || event.ctrlKey || event.shiftKey || event.altKey,
  }, location.origin)
  if (path === null) return
  event.preventDefault()
  if (path === location.pathname + location.search + location.hash) return
  navigate(path)
}
