import { topicPageHref } from './route.ts'

export { topicPageHref }

/** Page owned by the folder URL. Anything else is the first page. */
export function topicPage(search: string): number {
  const page = Number(new URLSearchParams(search).get('page') ?? 1)
  return Number.isInteger(page) && page >= 1 ? page : 1
}

/** A folder holds answers (#905): its count is the entry count.
 * Raw Q&A and 精华 are not counted; the API still sends those fields until #906. */
export function folderCount(topic: { entryCount?: number }): number {
  return topic.entryCount ?? 0
}

/** Folders that already have public answers, busiest first. Empty folders stay off the home row. */
export function hotTopics<T extends { entryCount?: number }>(items: readonly T[], limit = 3): T[] {
  return items.filter(topic => folderCount(topic) > 0).sort((a, b) => folderCount(b) - folderCount(a)).slice(0, limit)
}

/** The filter value of answers that sit in no folder (#1334); the same reserved id the API uses. */
export const UNCLASSIFIED_TOPIC = 'unclassified'

export interface FolderChip { id: string; name: string; count: number }

/** Chips of the answer filter (#1334): folders with answers, then 「未归类」 when it has any, so the numbers add up to the
 * total. `hits` is a search across every folder (`topicCounts`); without it the catalog counts are used. The selected
 * filter always stays in the row, with 0 when the search has no hit in it, so the active filter is never hidden (#1430). */
export function folderChips(list: { items: readonly { id: string; name: string; entryCount: number }[]; unclassifiedCount?: number } | undefined, hits?: Readonly<Record<string, number>>, selected = ''): FolderChip[] {
  const count = (id: string, catalog: number) => hits ? hits[id] ?? 0 : catalog
  const folders = (list?.items ?? []).filter(t => t.entryCount > 0).map(t => ({ id: t.id, name: t.name, count: count(t.id, t.entryCount) }))
  const rest = count(UNCLASSIFIED_TOPIC, list?.unclassifiedCount ?? 0)
  const chips = rest > 0 || (!hits && (list?.unclassifiedCount ?? 0) > 0) || selected === UNCLASSIFIED_TOPIC ? [...folders, { id: UNCLASSIFIED_TOPIC, name: '未归类', count: rest }] : folders
  const known = (list?.items ?? []).find(t => t.id === selected)
  return !selected || chips.some(c => c.id === selected) || !known ? chips : [...chips, { id: known.id, name: known.name, count: count(known.id, known.entryCount) }]
}

/** The line under the folder list that accounts for answers in no folder yet (#1334); empty when there are none. */
export function unclassifiedNote(count: number | undefined): string {
  return count && count > 0 ? `另有 ${count} 条答案还没归进文件夹。` : ''
}
