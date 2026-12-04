import type { Mood } from './mascot.ts'

// Each page state is carried by one Filo expression; the copy says what happened and what to do next.
export type StateKind = 'loading' | 'no-results' | 'need-login' | 'unavailable' | 'withdrawn' | 'not-found'
export const STATE_PRESETS: Record<StateKind, { mood: Mood; title: string; description: string }> = {
  loading: { mood: 'think', title: '夹夹正在翻找…', description: '通常一两秒就好。' },
  'no-results': { mood: 'puzzled', title: '没找到相关的答案', description: '换个说法试试，或者去看看全部答案。' },
  'need-login': { mood: 'curious', title: '登录后才能看全部原始讨论', description: '没登录也能看答案；全部原始讨论和原回答需要登录。' },
  unavailable: { mood: 'sleepy', title: '夹夹打了个盹，暂时连不上', description: '通常几分钟后就会恢复，你看到的是上一次成功加载的内容。' },
  withdrawn: { mood: 'shy', title: '这条内容已经撤回了', description: '提问人或管理员撤回了它，引用它的答案也一起下线了。' },
  'not-found': { mood: 'puzzled', title: '这一页找不到了', description: '链接可能写错了，或者页面已经搬走。' },
}

// Entry types as the API names them (#218), their labels and per-theme chip tints (see --chip-* in
// index.css), each with a same-hue ink for its label.
export const ENTRY_TYPE_ORDER = ['method', 'concept', 'comparison', 'link', 'career', 'industry', 'discussion'] as const
type EntryType = typeof ENTRY_TYPE_ORDER[number]
export const ENTRY_TYPE_LABEL: Record<EntryType, string> = {
  // `discussion` reads 观点对比 (#905): 群友讨论 is only a raw standalone message on /discussions. The
  // event value stays 群友讨论 (analytics.ts `eventTypeLabel`).
  method: '方法', concept: '概念', comparison: '选型', link: '解读', career: '求职', industry: '公司行业', discussion: '观点对比',
}
const CHIP: Record<EntryType, string> = {
  method: 'bg-chip-method text-chip-method-ink',
  concept: 'bg-chip-concept text-chip-concept-ink',
  comparison: 'bg-chip-pick text-chip-pick-ink',
  link: 'bg-chip-read text-chip-read-ink',
  career: 'bg-chip-career text-chip-career-ink',
  industry: 'bg-chip-company text-chip-company-ink',
  discussion: 'bg-chip-discussion text-chip-discussion-ink',
}
const EXTRA_CHIP: Record<string, string> = {
  qa: 'bg-chip-career text-chip-career-ink',
  interview: 'bg-chip-career text-chip-career-ink',
}
export const chipClass = (type: string) => CHIP[type as EntryType] ?? EXTRA_CHIP[type] ?? 'bg-muted'
// The type's ink as a dot colour, for filters. Literal class names so Tailwind generates them.
const DOT: Record<EntryType, string> = {
  method: 'bg-chip-method-ink', concept: 'bg-chip-concept-ink', comparison: 'bg-chip-pick-ink', link: 'bg-chip-read-ink',
  career: 'bg-chip-career-ink', industry: 'bg-chip-company-ink', discussion: 'bg-chip-discussion-ink',
}
export const dotClass = (type: string) => DOT[type as EntryType] ?? 'bg-muted-foreground'
export const typeLabel = (type: string) => ENTRY_TYPE_LABEL[type as EntryType] ?? '答案'
