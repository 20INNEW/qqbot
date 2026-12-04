// 原始讨论列表的折叠（#1338）。服务端分页不变，总数不变；这一页里：
// - 同一条提问（去掉空白、标点、大小写后相同）只显示最新的一条，带「另有 N 条相同提问」；
// - 没有上下文的提问（接口的 lowInfo）收在列表末尾的折叠里，点开才看。
// 每一条都算在其中一处，所以「显示 + 相同提问 + 折叠」加起来等于这一页的条数。纯函数，有单元测试。
import type { Conversation } from '@/types'

type Qa = Extract<Conversation, { kind: 'qa' }>
export type FoldedRow = { item: Conversation; same: number }
export type Folded = { rows: FoldedRow[]; low: FoldedRow[]; merged: number }

const KEY_DROP = /[\s\p{P}\p{S}]+/gu
export const questionKey = (text: string) => text.toLowerCase().replace(KEY_DROP, '')

export function foldQaRows(items: readonly Conversation[]): Folded {
  const rows: FoldedRow[] = []
  const low: FoldedRow[] = []
  const seen = new Map<string, FoldedRow>()
  let merged = 0
  for (const item of items) {
    if (item.kind !== 'qa') { rows.push({ item, same: 0 }); continue }
    // Search already kept these apart and attached a subtitle (#1710). Folding them again would hide that.
    if ((item as Qa).listSubtitle) { (item.lowInfo ? low : rows).push({ item, same: 0 }); continue }
    const key = questionKey((item as Qa).question.text)
    const first = key ? seen.get(key) : undefined
    if (first) { first.same++; merged++; continue }
    const row: FoldedRow = { item, same: 0 }
    if (key) seen.set(key, row)
    ;(item.lowInfo ? low : rows).push(row)
  }
  return { rows, low, merged }
}
