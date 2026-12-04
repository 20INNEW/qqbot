// Reports feedback_impression (#1464) the first time an element is on screen. Without IntersectionObserver
// (old browsers, tests) the element counts as seen once it is mounted.
import { useEffect, useRef } from 'react'
import { report, takeFeedbackImpression, type ImpressionTarget } from './analytics'

export function useFeedbackImpression<T extends Element>(target: ImpressionTarget | null, isAdmin?: unknown) {
  const ref = useRef<T>(null)
  const key = target ? JSON.stringify(target) : ''
  useEffect(() => {
    const el = ref.current
    if (!target || !el) return
    const seen = () => report(takeFeedbackImpression(target, isAdmin))
    if (typeof IntersectionObserver === 'undefined') { seen(); return }
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { seen(); io.disconnect() }
    }, { threshold: 0.6 })
    io.observe(el)
    return () => io.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, isAdmin])
  return ref
}
