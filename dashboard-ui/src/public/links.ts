/** A link to this site, as a path the in-app router can open; null for anything else. Answers from
 * 夹夹 cite entries and Q&A by their full site address. */
export function sameOriginPath(href: string, origin: string): string | null {
  if (!href || href.startsWith('//')) return null
  try {
    const url = new URL(href, origin)
    if (url.origin !== origin || !/^https?:$/.test(url.protocol)) return null
    return url.pathname + url.search + url.hash
  } catch { return null }
}
