// Filters on 全部问答 (#226): whether a Q&A became an entry, and who asked. The asker is the name
// the reader is shown (a pseudonym unless they are a member), so the server matches it the same way.
// Pure, so it is unit-tested.

export type EntryFilter = '' | 'yes' | 'no'
export const ENTRY_FILTERS: readonly (readonly [EntryFilter, string])[] = [['', '全部'], ['yes', '已整理成答案'], ['no', '还没整理']]
export const SPEAKER_MAX = 64

export type QaFilters = { page: number; pageSize: number; view: 'qa' | 'other'; q: string; from: string; to: string; entry: EntryFilter; speaker: string; topic?: string }

/** The list request. Entry status only applies to Q&As; the server rejects it on the other tab. */
export function conversationsQuery(f: QaFilters) {
  return new URLSearchParams({
    page: String(f.page), pageSize: String(f.pageSize), view: f.view,
    ...(f.q && { q: f.q }), ...(f.from && { from: f.from }), ...(f.to && { to: f.to }),
    ...(f.view === 'qa' && f.entry && { entry: f.entry }), ...(f.speaker && { speaker: f.speaker }), ...(f.topic && { topic: f.topic }),
  }).toString()
}

/** `?speaker=` from a shared link; anything the server would reject is ignored. */
export function speakerParam(search: string) {
  const s = new URLSearchParams(search).get('speaker')?.trim() ?? ''
  return [...s].length <= SPEAKER_MAX ? s : ''
}
export const speakerHref = (speaker: string) => `/discussions?${new URLSearchParams({ speaker })}`

/** Applied discussion search. Spaces are not a query; the box itself stops at 120. */
export const QA_SEARCH_MAX = 120
export function qaSearchText(value: string) {
  return value.trim().slice(0, QA_SEARCH_MAX)
}

/** The same address without `q`. `id`, `speaker`, `view` and every other param stay.
 * When `q` is already absent the original search string is kept, so nothing is rewritten. */
export function withoutSearchParam(pathname: string, search: string) {
  const params = new URLSearchParams(search)
  if (!params.has('q')) return pathname + search
  params.delete('q')
  const qs = params.toString()
  return qs ? `${pathname}?${qs}` : pathname
}
