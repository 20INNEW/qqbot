import { useEffect, useRef } from 'react'
import { createPageEngagement, pageScrollRatio, report, watchPageContent, type ScrollBox } from './analytics'
import { usageAdmin, usageAdminReady } from './is-admin.ts'

function scrollBoxes(): ScrollBox[] {
  const boxes: ScrollBox[] = [{
    scrollTop: window.scrollY,
    scrollHeight: document.documentElement.scrollHeight,
    clientHeight: window.innerHeight,
  }]
  const root = document.querySelector('[data-scroll-root]')
  if (root instanceof HTMLElement) boxes.push({ scrollTop: root.scrollTop, scrollHeight: root.scrollHeight, clientHeight: root.clientHeight })
  return boxes
}

/** Foreground time and scroll depth for one public URL. `visibilitychange` pauses the clock.
 * Leaving the document uses `pagehide`; an in-app navigation settles the page being left,
 * because that navigation does not fire `pagehide`. */
export function usePageAnalytics(path: string, isAdmin: unknown, accountLoading = false) {
  const tracker = useRef<ReturnType<typeof createPageEngagement> | null>(null)
  if (!tracker.current) tracker.current = createPageEngagement()
  // Same boolean as 问夹夹入口, once `/api/auth/me` has settled. `isAdmin` is that value from the page.
  tracker.current.setAdmin(usageAdminReady() ? usageAdmin() : isAdmin)
  const waiting = useRef(accountLoading)
  waiting.current = accountLoading
  useEffect(() => {
    const current = tracker.current!
    const stamp = () => { if (usageAdminReady()) current.setAdmin(usageAdmin()) }
    const stopWatch = watchPageContent(() => {
      // A detail page's tiers wait here until the page calls notePageContent with its category.
      if (!usageAdminReady()) return []
      stamp()
      const events = current.applyContent()
      for (const event of events) report(event)
      return events
    })
    const emitScroll = () => {
      if (waiting.current || !usageAdminReady()) return
      stamp()
      for (const event of current.scroll(pageScrollRatio(scrollBoxes()))) report(event)
    }
    stamp()
    report(current.enter(path, Date.now(), document.visibilityState !== 'hidden'))
    emitScroll()
    const onVisibility = () => current.visibility(document.visibilityState !== 'hidden', Date.now())
    const onHide = () => { stamp(); report(current.pagehide(Date.now())) }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onHide)
    window.addEventListener('scroll', emitScroll, { passive: true })
    document.addEventListener('scroll', emitScroll, { capture: true, passive: true })
    return () => {
      stopWatch()
      stamp()
      report(current.pagehide(Date.now()))
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onHide)
      window.removeEventListener('scroll', emitScroll)
      document.removeEventListener('scroll', emitScroll, true)
    }
  }, [path])
  useEffect(() => {
    if (accountLoading || !usageAdminReady() || !tracker.current) return
    tracker.current.setAdmin(usageAdmin())
    for (const event of tracker.current.scroll(pageScrollRatio(scrollBoxes()))) report(event)
  }, [accountLoading, path])
}
