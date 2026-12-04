/** Boundaries for GFM bare autolinks in Chinese UI copy (#1023, #1075). */

const FULLWIDTH_PUNCT =
  /[\u3001\u3002\u3010\u3011\u300a\u300b\u300c\u300d\u300e\u300f\u3030\uFE10-\uFE19\uFE30-\uFE4F\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65]/

/** True when this character must not stay on the tail of a bare autolink. */
export function isAutolinkTailChar(ch: string): boolean {
  if (FULLWIDTH_PUNCT.test(ch) || /[\u2010-\u201F\u2026]/.test(ch)) return true
  const cp = ch.codePointAt(0)!
  if (cp >= 0x4E00 && cp <= 0x9FFF) return true
  if (cp >= 0x3400 && cp <= 0x4DBF) return true
  return false
}

function trimUnbalancedClosing(url: string): string {
  let out = url
  for (;;) {
    const last = out.at(-1)
    if (!last || (last !== ')' && last !== '）')) break
    const opens = (out.match(/[(（]/g) ?? []).length
    const closes = (out.match(/[)）]/g) ?? []).length
    if (closes <= opens) break
    out = out.slice(0, -1)
  }
  return out
}

function isHan(ch: string): boolean {
  const cp = ch.codePointAt(0)!
  return (cp >= 0x4E00 && cp <= 0x9FFF) || (cp >= 0x3400 && cp <= 0x4DBF)
}

/** Fullwidth sentence punctuation. Parentheses are paired separately (#1075). */
function isSentencePunct(ch: string): boolean {
  return ch !== '（' && ch !== '）' && isAutolinkTailChar(ch) && !isHan(ch)
}

/** Exclusive end of a `（…）` group that closes before any sentence punctuation, or -1. */
function balancedFullwidthEnd(chars: string[], openAt: number): number {
  let depth = 0
  for (let i = openAt; i < chars.length; i++) {
    const ch = chars[i]
    if (ch === '（' || ch === '(') depth++
    else if (ch === '）' || ch === ')') {
      depth--
      if (depth === 0) return i + 1
    } else if (isSentencePunct(ch)) return -1
  }
  return -1
}

/**
 * Cut a bare autolink at the first fullwidth punctuation (#1023, #1075).
 * Consecutive marks such as `），` stay outside the link, so ASCII after them is not swallowed.
 * A fullwidth parenthesis stays only when it closes an opener already in the URL.
 * Halfwidth URL characters are left to the autolinker and `trimUnbalancedClosing`.
 */
export function trimAutolinkUrl(raw: string): string {
  const chars = [...raw]
  let open = 0
  let end = chars.length
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (ch === '(') { open++; continue }
    if (ch === ')') { if (open > 0) open--; continue }
    if (ch === '（') {
      const close = balancedFullwidthEnd(chars, i)
      if (close === -1) { end = i; break }
      i = close - 1
      continue
    }
    if (ch === '）') {
      if (open > 0) { open--; continue }
      end = i
      break
    }
    if (isSentencePunct(ch)) { end = i; break }
  }
  let url = chars.slice(0, end).join('')
  while (url.length > 0 && isHan(url.at(-1)!)) url = url.slice(0, -1)
  return trimUnbalancedClosing(url)
}

type MdNode = { type: string; url?: string; value?: string; children?: MdNode[] }

/** The tail cut off an autolink can hold another bare URL, because GFM reads until whitespace. */
function linkifyPlain(value: string): MdNode[] {
  if (!value) return []
  const m = /https?:\/\/\S+/.exec(value)
  if (!m || m.index == null) return [{ type: 'text', value }]
  const out: MdNode[] = []
  if (m.index > 0) out.push({ type: 'text', value: value.slice(0, m.index) })
  const raw = m[0]
  const trimmed = trimAutolinkUrl(raw)
  const cut = trimmed.length > 0 && trimmed.length < raw.length
  const href = cut ? trimmed : raw
  if (href.startsWith('http')) out.push({ type: 'link', url: href, children: [{ type: 'text', value: href }] })
  const rest = (cut ? raw.slice(trimmed.length) : '') + value.slice(m.index + raw.length)
  out.push(...linkifyPlain(rest))
  return out
}

function collectLinks(node: MdNode, parent: MdNode | null, index: number | null, out: { node: MdNode; parent: MdNode; index: number }[]) {
  if (node.type === 'link' && parent && index != null) out.push({ node, parent, index })
  node.children?.forEach((child, i) => collectLinks(child, node, i, out))
}

/** After remark-gfm: keep autolink href/text from swallowing fullwidth punctuation and the prose after it. */
export function remarkLinkifyBounds() {
  return (tree: MdNode) => {
    const links: { node: MdNode; parent: MdNode; index: number }[] = []
    collectLinks(tree, null, null, links)
    for (const { node, parent, index } of links.reverse()) {
      const href = node.url
      // Only absolute http(s) autolinks can swallow prose; a site path such as `/qa/<id>-中文` is the whole target (#1316).
      if (!href || !/^https?:\/\//i.test(href)) continue
      const trimmed = trimAutolinkUrl(href)
      if (trimmed === href) continue
      const extra = href.slice(trimmed.length)
      node.url = trimmed
      const child = node.children?.[0]
      if (child?.type === 'text' && typeof child.value === 'string' && child.value.endsWith(extra))
        child.value = child.value.slice(0, -extra.length)
      parent.children!.splice(index + 1, 0, ...linkifyPlain(extra))
    }
  }
}

// Fullwidth closers 》〉“”‘’：…—～ end a path too (#1328); a path glued to Han text keeps the Han in its slug (known limit).
const CITE_CLOSERS = '\\s<>`*()\\[\\]（）「」『』【】，。；、！？,;》〉“”‘’：…—～·}|\\\\'
const CITE_PATH_RE = new RegExp(`(出处[:：]\\s*)(/(?:qa/[A-Za-z0-9%][^${CITE_CLOSERS}]*|entries\\?[^${CITE_CLOSERS}]+))|(?<![\\w/.%-])(/entries\\?id=[A-Za-z0-9-]+)|(?<![\\w/.%-])(/qa/[A-Za-z0-9%][^${CITE_CLOSERS}]*)`, 'g')
// The second alternative (#1316): an entries page written inline, `（/entries?id=<uuid>）`, is linked wherever it appears.
// The third (#1325): so is a /qa/ path, whether or not 出处： leads it (`出处：/qa/A 和 /qa/B`, `在 /qa/B 里也提到过`).
const TRAILING_DOTS = /[.:!?'"”]+$/

/** `%E6%A0%A1` back to readable text; a malformed escape leaves the text as it was. */
export function readablePath(path: string): string {
  try { return decodeURIComponent(path) } catch { return path }
}

/** `/qa/a/qa/b` is two paths only when the first is just `/qa/<id>` and the second starts with a valid id char. */
function splitCitePath(path: string): string[] {
  const parts: string[] = []
  let rest = path
  for (let m = SPLIT_RE.exec(rest); m; m = SPLIT_RE.exec(rest)) {
    parts.push(m[1])
    rest = m[2]
  }
  parts.push(rest)
  return parts
}
const SPLIT_RE = /^(\/qa\/[^/?#]+)(\/qa\/[A-Za-z0-9%].*)$/

/** A site path written bare after 出处 (the model's relative path, #1307) becomes a link whose text is decoded. */
function citeLinks(value: string): MdNode[] | null {
  CITE_PATH_RE.lastIndex = 0
  const out: MdNode[] = []
  let at = 0
  for (let m = CITE_PATH_RE.exec(value); m; m = CITE_PATH_RE.exec(value)) {
    const full = m[2] ?? m[3] ?? m[4]
    // ASCII ! ? : " ' . right before Han text ends the path (the Han is prose, not slug).
    const cut = /[.:!?'"]+(?=[\u3400-\u4dbf\u4e00-\u9fff])/.exec(full.slice(1))
    const raw = cut ? full.slice(0, cut.index + 1) : full
    const tail = m[2] || m[4] ? TRAILING_DOTS.exec(raw)?.[0] ?? '' : ''
    const path = raw.slice(0, raw.length - tail.length)
    out.push({ type: 'text', value: value.slice(at, m.index) + (m[1] ?? '') })
    // #1328: `/qa/x/qa/y` written end to end is two paths; the id must be a bare segment and the next id valid.
    for (const part of splitCitePath(path)) out.push({ type: 'link', url: part, children: [{ type: 'text', value: readablePath(part) }] })
    at = m.index + m[0].length - (full.length - raw.length) - tail.length
  }
  if (!out.length) return null
  out.push({ type: 'text', value: value.slice(at) })
  return out
}

function walkCite(node: MdNode) {
  if (!node.children || node.type === 'link' || node.type === 'linkReference' || node.type === 'inlineCode' || node.type === 'code') return
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i]
    if (child.type === 'text' && typeof child.value === 'string') {
      const parts = citeLinks(child.value)
      if (parts) {
        const kept = parts.filter(p => p.type !== 'text' || p.value)
        node.children.splice(i, 1, ...kept)
        i += kept.length - 1
      }
    } else walkCite(child)
  }
}

/**
 * Before remark-gfm links are bounded: `出处：/qa/…%E6…` stored in earlier answers is a plain text node to markdown.
 * Links the model did write keep their href; one whose text is that same encoded path is shown decoded.
 */
export function remarkCiteLinks() {
  return (tree: MdNode) => {
    walkCite(tree)
    const links: { node: MdNode; parent: MdNode; index: number }[] = []
    collectLinks(tree, null, null, links)
    for (const { node } of links) {
      const child = node.children?.length === 1 ? node.children[0] : null
      if (child?.type === 'text' && typeof child.value === 'string' && child.value === node.url && child.value.startsWith('/') && /%[0-9A-Fa-f]{2}/.test(child.value))
        child.value = readablePath(child.value)
    }
  }
}
