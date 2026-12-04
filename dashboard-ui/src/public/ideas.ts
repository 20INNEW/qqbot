// 群友点子墙 (#1283) 里页面和测试共用的纯规则。Worker 一侧是 gateway/lib/idea-wall.js。
import { ANONYMOUS, rescanIdea } from '../../../gateway/lib/idea-wall.js'

export interface IdeaItem { id: number; text: string; date?: string }
export { ANONYMOUS }
export const IDEAS_PATH = '/api/public/ideas'
export const IDEAS_EMPTY = '点子墙还是空的。'

/** 接口返回的点子，渲染前再过一遍和 Worker 同一条扫描；过不了的丢掉。 */
export function visibleIdeas(items: readonly unknown[] | undefined): IdeaItem[] {
  return (items ?? []).map(item => rescanIdea(item) as IdeaItem | undefined).filter((item): item is IdeaItem => !!item)
}

/** 翻页游标只认 Worker 给的那种形状（<ISO 时间>~<id>），别的一律不拼进地址。 */
const CURSOR = /^\d{4}-\d{2}-\d{2}T[0-9:.]{8,12}Z~[1-9]\d{0,15}$/
export const validCursor = (value: unknown): value is string => typeof value === 'string' && CURSOR.test(value)
/** 下一页的地址；没有游标或游标不对就是 undefined（不再翻）。 */
export const ideasPageUrl = (base: string, next: unknown): string | undefined => validCursor(next) ? `${base}?before=${encodeURIComponent(next)}` : undefined
/** 合并两页，按 id 去重，保持先后顺序。 */
export function mergeById<T extends { id: number }>(first: readonly T[], more: readonly T[]): T[] {
  const seen = new Set(first.map(item => item.id))
  return [...first, ...more.filter(item => !seen.has(item.id) && !!seen.add(item.id))]
}
