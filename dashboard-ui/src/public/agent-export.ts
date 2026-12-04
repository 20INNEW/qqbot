// 问夹夹 conversation export (#1462): the whole conversation as Markdown, built in the browser from the
// messages the panel already holds. No request, no model call, no daily question spent. Pure, so it is unit-tested.
import { sameOriginPath } from './links.ts'

export type ExportMessage = { role: 'user' | 'agent'; text: string; state: string; example?: string }
/** `all`: every round. `last`: only the last `n` rounds. `answers`: only 夹夹's answers, no questions. */
export type ExportScope = 'all' | 'last' | 'answers'
export const LAST_ROUNDS = 3
export const EXPORT_SCOPES: { scope: ExportScope; label: string }[] = [
  { scope: 'all', label: '全部轮次' }, { scope: 'last', label: `最后 ${LAST_ROUNDS} 轮` }, { scope: 'answers', label: '只要回答' },
]
export type ExportAction = '复制' | '下载' | '分享'

type Round = { question: string; answer: string }

/** Rounds a reader can take away: finished question/answer pairs. Examples (not the reader's own), failed and
 * empty answers are left out; a stopped answer keeps the text that was shown. */
export function exportRounds(messages: ExportMessage[]): Round[] {
  const rounds: Round[] = []
  let question = ''
  for (const m of messages) {
    if (m.example) { question = ''; continue }
    if (m.role === 'user') { question = m.text.trim(); continue }
    const answer = m.text.trim()
    if (question && answer && m.state !== 'streaming' && m.state !== 'failed') rounds.push({ question, answer })
    question = ''
  }
  return rounds
}

export const canExport = (signedIn: boolean, messages: ExportMessage[]) => signedIn && exportRounds(messages).length > 0

/** Site-internal links (`/entry/..`, `#/..`-free paths) become full addresses so they work outside the site. */
export function absolutizeLinks(markdown: string, origin: string): string {
  const full = (href: string) => {
    if (!href.startsWith('/') || href.startsWith('//')) return null
    const path = sameOriginPath(href, origin)
    return path ? origin + path : null
  }
  return markdown
    // [text](/path "title") and ![alt](/path)
    .replace(/(\]\()(\/[^\s)]*)/g, (all, open: string, href: string) => { const url = full(href); return url ? open + url : all })
    // [label]: /path reference definitions
    .replace(/^(\s{0,3}\[[^\]\n]+\]:\s*)(\/\S*)/gm, (all, open: string, href: string) => { const url = full(href); return url ? open + url : all })
    // <a href="/path">
    .replace(/(href=")(\/[^"]*)/g, (all, open: string, href: string) => { const url = full(href); return url ? open + url : all })
}

// Internal source markers the model sometimes leaves in the body (#1474): `【e:<id>】` (entry), `【q:<id>】` (public Q&A),
// also several in one bracket (`【e:a，q:b】`). They mean nothing to a reader and repeat the source links, so the export
// drops them. Half-width `[e:<id>]` / `(e:<id>)` go too (#1480), but never a Markdown link: `[e:x](/p)`, `[e:x][ref]`,
// `[e:x]: url` and `[t](e:x)` are left alone. Code is copied as written: inline spans, ``` and ~~~ fences, and
// 4-space/tab indented code blocks.
const MARKER_CODE = '\\u0060{3}[\\s\\S]*?(?:\\u0060{3}|$)|\\u0060[^\\u0060\\n]*(?:\\u0060|$)'
const ID = '[\\w-]+', IDS = `[eq]:${ID}(?:\\s*[,，、]\\s*[eq]:${ID})*`
const MARKER = `【\\s*[eq][:：][^【】\\n]*】|(?<![\\w\\]])\\[\\s*${IDS}\\s*\\](?![(\\[:])|(?<![\\w\\]])\\(\\s*${IDS}\\s*\\)`
const INTERNAL_MARKER = new RegExp(`(${MARKER_CODE})|([ \\t]*)(?:${MARKER})`, 'giu')

function stripLine(text: string): string {
  return text.replace(INTERNAL_MARKER, (all, code: string | undefined, space: string | undefined, offset: number, whole: string) => {
    if (code !== undefined) return all
    const next = whole[offset + all.length], before = whole[offset - 1]
    const lineStart = before === undefined || before === '\n', lineEnd = next === undefined || next === '\n'
    // Indentation in front of a marker that starts a line is kept (it may be a list or quote level); a marker that
    // leaves the line empty takes its indentation with it.
    if (lineStart) return lineEnd ? '' : space ?? ''
    // A space survives only between two words; before punctuation or a line end it goes.
    return space && !lineEnd && !/[\s,，、;；.。!！?？:：)）\]】]/u.test(next) ? space : ''
  })
}

const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s/
const INDENTED = /^(?:\t| {4})/
/** Split into runs of ordinary text (true) and code lines (false): ``` / ~~~ fences and indented code blocks. */
function splitCode(text: string): { code: boolean; text: string }[] {
  const lines = text.split('\n'), flags: boolean[] = []
  let fence: { ch: string; len: number } | null = null, lastText = '', prevBlank = true, inIndented = false
  for (const line of lines) {
    const blank = line.trim() === ''
    if (fence) {
      flags.push(true)
      const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (m && m[1][0] === fence.ch && m[1].length >= fence.len) fence = null
      prevBlank = blank; continue
    }
    const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fence = { ch: open[1][0], len: open[1].length }; flags.push(true); inIndented = false; prevBlank = false; continue
    }
    if (INDENTED.test(line) && !blank) {
      // Indented code starts after a blank line (or at the top) and not inside a list or its continuation.
      if (inIndented || (prevBlank && !LIST_ITEM.test(lastText) && !INDENTED.test(lastText))) { inIndented = true; flags.push(true); prevBlank = false; continue }
    } else if (!blank) inIndented = false
    flags.push(false)
    if (!blank) lastText = line
    prevBlank = blank
  }
  const out: { code: boolean; text: string }[] = []
  lines.forEach((line, i) => {
    const code = flags[i], piece = i < lines.length - 1 ? line + '\n' : line, last = out[out.length - 1]
    if (last && last.code === code) last.text += piece; else out.push({ code, text: piece })
  })
  return out
}

export function stripInternalMarkers(text: string): string {
  return splitCode(text).map(p => (p.code ? p.text : stripLine(p.text))).join('')
}

const pad = (n: number) => String(n).padStart(2, '0')
/** Beijing date, YYYY-MM-DD, like the rest of the site. */
export function exportDate(now: Date): string {
  const b = new Date(now.getTime() + 8 * 3600_000)
  return `${b.getUTCFullYear()}-${pad(b.getUTCMonth() + 1)}-${pad(b.getUTCDate())}`
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
export function exportTitle(title: string, rounds: Round[]): string {
  const t = oneLine(title) || oneLine(rounds[0]?.question ?? '')
  return (t.length > 60 ? t.slice(0, 60) + '…' : t) || '和夹夹的对话'
}

/** The conversation as Markdown, oldest round first. The title and export date head it. */
export function buildMarkdown(messages: ExportMessage[], opts: { title: string; origin: string; now: Date; scope?: ExportScope; lastRounds?: number }): string {
  const all = exportRounds(messages), scope = opts.scope ?? 'all'
  const rounds = scope === 'last' ? all.slice(-Math.max(1, opts.lastRounds ?? LAST_ROUNDS)) : all
  const head = [`# ${exportTitle(opts.title, all)}`, '', `导出日期：${exportDate(opts.now)}　来源：问夹夹（${opts.origin}）`]
  if (scope === 'last' && rounds.length < all.length) head.push('', `> 共 ${all.length} 轮，这里只导出最后 ${rounds.length} 轮。`)
  const body = rounds.map((r, i) => {
    const n = all.length - rounds.length + i + 1
    const answer = absolutizeLinks(stripInternalMarkers(r.answer), opts.origin)
    return scope === 'answers' ? `## 回答 ${n}\n\n${answer}` : `## 第 ${n} 轮\n\n### 提问\n\n${r.question}\n\n### 回答\n\n${answer}`
  })
  return [...head, '', ...body.flatMap(b => [b, ''])].join('\n').replace(/\n+$/, '\n')
}

/** A file name that is safe on every system: no path characters, no control characters, bounded length. */
export function exportFilename(title: string, now: Date): string {
  const safe = oneLine(title).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/^\.+/, '').slice(0, 40).trim() || '和夹夹的对话'
  return `${safe}-${exportDate(now)}.md`
}
