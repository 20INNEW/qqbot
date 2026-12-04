import { redactPublicAccounts } from '../../../gateway/lib/public-accounts.js'

// Small presentation rules shared by the public pages; kept pure so they are unit-tested.

/** 页面上的公开正文。摘要截断之前去掉账号。 */
export function publicText(text: string): string {
  return redactPublicAccounts(text ?? '')
}

/** "约 1,300 字": readers want a sense of length, not an exact count. */
export function answerLength(text: string): string {
  const n = [...publicText(text)].length
  return n < 100 ? '不到 100 字' : `约 ${(Math.round(n / 100) * 100).toLocaleString('en-US')} 字`
}

/** One-line preview of markdown-ish text: headings, emphasis, list marks and link targets removed. */
export function excerpt(text: string, max = 90): string {
  const plain = publicText(text)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+\.|>)\s+/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = [...plain]
  return chars.length > max ? chars.slice(0, max).join('') + '…' : plain
}

export const kindLabel = (kind: string) => ({ qa: '问题与答案', discussion: '讨论观点', reference: '参考资料' } as Record<string, string>)[kind] ?? '群聊精华'

/** The first few interview questions, shortened, as list tags. */
export const interviewTags = (questions: string[], count = 3) => questions.filter(q => q.trim()).slice(0, count).map(q => excerpt(q, 18))

type ReportDates = { kind: 'daily' | 'weekly'; date: string; from: string; to: string }
const monthDay = (date: string) => { const [, m, d] = date.split('-'); return `${Number(m)} 月 ${Number(d)} 日` }
const short = (date: string) => date.slice(5)
export const reportHeading = (r: ReportDates) => r.kind === 'daily' ? `${monthDay(r.date)} · 日报` : `周报 · ${short(r.from)} – ${short(r.to)}`

export function weekday(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  return '周' + '日一二三四五六'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
}

/** Times are shown in Beijing time, the group's time zone and the server's day boundary
 * (dashboard.reportTimeZone): "09-30 21:28". */
export const beijingTime = (t: string, withDate = true) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', ...(withDate ? { month: '2-digit', day: '2-digit' } : {}), hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(t)).replace('/', '-')
/** Avatar text for a speaker: the pseudonym number, or 夹 for the bot. */
export const initialOf = (speaker: string) => speaker === 'bot' ? '夹' : speaker.replace(/^群友/, '').slice(-2) || '友'

/** Report items link to the entry once the Q&A was distilled into one (#220), else to the Q&A. */
export function reportLinkLabel(url: string) {
  try { return new URL(url, 'https://site.invalid').pathname === '/entries' ? '看整理好的答案 →' : '看原始讨论 →' } catch { return '看原始讨论 →' }
}

/** #734: a contributor's link, shown as github.com/name or the bare host, never the whole URL. */
export function linkLabel(link: string): string {
  try {
    const url = new URL(link)
    const host = url.hostname.replace(/^www\./, '')
    const first = url.pathname.split('/').filter(Boolean)[0]
    return host === 'github.com' && first ? `github.com/${first}` : host
  } catch { return '个人链接' }
}

/** #741: time in the group, next to a level. */
export const monthsLabel = (months: number) => months < 1 ? '入群不到 1 个月' : `入群 ${months} 个月`
