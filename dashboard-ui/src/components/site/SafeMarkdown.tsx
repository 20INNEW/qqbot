import type { MouseEvent, ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowUpRight } from 'lucide-react'
import { remarkCiteLinks, remarkLinkifyBounds } from '@/public/linkify'
import { sameOriginPath } from '@/public/links'
import { publicText } from '@/public/present'
import { Highlight } from './SafeText'

// The markdown renderer for SafeText. Only SafeText.tsx may import this, and only dynamically (#1359).
export default function SafeMarkdown({ text, q = '', onLink }: { text: string; q?: string; onLink?: (href: string, title: string) => void }) {
  const decorate = (nodes: ReactNode) => Array.isArray(nodes) ? nodes.map((n, i) => <Highlight key={i} q={q}>{n}</Highlight>) : <Highlight q={q}>{nodes}</Highlight>
  return <div className="prose-safe"><ReactMarkdown remarkPlugins={[remarkGfm, remarkCiteLinks, remarkLinkifyBounds]} skipHtml components={{
    p: ({ children }) => <p>{decorate(children)}</p>, li: ({ children }) => <li>{decorate(children)}</li>,
    a: ({ href, children }) => {
      // Links to this site (夹夹 cites entries and Q&A) open in place; other https links in a new tab.
      const local = href ? sameOriginPath(href, location.origin) : null
      const click = onLink && href ? (event: MouseEvent<HTMLAnchorElement>) => onLink(href, event.currentTarget.textContent?.replace(/\s+/g, ' ').trim() ?? '') : undefined
      if (local) return <a href={local} onClick={click}>{children}</a>
      return href?.startsWith('https://') ? <a href={href} target="_blank" rel="noopener noreferrer nofollow" onClick={click}>{children}<ArrowUpRight className="inline size-3 ml-0.5" /></a> : <span>{children}</span>
    },
    img: () => <span className="text-muted-foreground">[图片不公开展示]</span>,
    table: ({ children }) => <div className="overflow-x-auto max-w-full"><table>{children}</table></div>,
  }}>{publicText(text)}</ReactMarkdown></div>
}
