// #1522: the Worker renders a public page's article into #root (gateway/lib/page-document.js). createRoot replaces it on the
// first commit, so it is read once, before React starts, and only served back for the URL it was rendered for.
const root = typeof document === 'undefined' ? null : document.getElementById('root')
const article = root?.querySelector('article')
const html = article?.outerHTML ?? ''
const url = typeof location === 'undefined' ? '' : location.pathname + location.search

/** The server-rendered article for this URL, or '' once the visitor navigated elsewhere in the app. */
export function ssrBodyFor(current: string): string {
  return html && current === url ? html : ''
}
