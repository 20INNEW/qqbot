import { lazy, Suspense, type ReactNode } from 'react'
import { publicText } from '@/public/present'

// Untrusted group text: markdown without HTML, https links (or links to this site) only, no images.
export function Highlight({ children, q }: { children: ReactNode; q: string }) {
  if (typeof children !== 'string' || !q) return <>{children}</>
  const parts: ReactNode[] = [], lower = children.toLowerCase(), needle = q.toLowerCase()
  let start = 0, at = lower.indexOf(needle)
  while (at !== -1) { parts.push(children.slice(start, at), <mark key={at}>{children.slice(at, at + q.length)}</mark>); start = at + q.length; at = lower.indexOf(needle, start) }
  parts.push(children.slice(start)); return <>{parts}</>
}
// #1359: react-markdown + remark-gfm (~130 kB raw) load on first use, not with the entry chunk. Until
// they arrive the text shows as plain text, so nothing is blank; markdown only adds formatting.
// Do not import SafeMarkdown statically (test/public-route-split.test.ts guards this).
const SafeMarkdown = lazy(() => import('./SafeMarkdown'))
export function SafeText(props: { text: string; q?: string; onLink?: (href: string, title: string) => void }) {
  return <Suspense fallback={<div className="prose-safe whitespace-pre-wrap">{publicText(props.text)}</div>}><SafeMarkdown {...props} /></Suspense>
}
