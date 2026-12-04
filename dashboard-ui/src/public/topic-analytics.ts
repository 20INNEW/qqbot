// Topic folder usage (#534). Names and fields stay fixed
// once they have been sent. `topic` is a top-level slug from GET /api/public/topics, never a
// subfolder, a path, or a free-text label. Subfolders are `sub` only, and only when one was opened.
import { clip, isAdminFlag, report, type AnalyticsData, type AnalyticsEvent } from './analytics.ts'
import { usageAdmin } from './is-admin.ts'

/** Same shape as the catalog id: lowercase letters, digits, hyphens, at most 40. */
export const TOPIC_SLUG = /^[a-z0-9-]{1,40}$/
/** Only the nav sends the list view. Home, 问答 and direct opens were dropped in #793: no page sends them. */
export const TOPIC_LIST_SOURCES = ['nav'] as const
export const TOPIC_LIST_LAYOUTS = ['mobile', 'desktop'] as const
export const TOPIC_OPEN_FROM = ['topic_list', 'home_hot', 'qa_card', 'breadcrumb', 'sub_nav'] as const
/** 精华 / 问答 / 讨论 rows left the folders with #905; a folder row is now an answer and reports 条目. */
export const TOPIC_ITEM_KINDS = ['精华', '问答', '讨论', '条目'] as const
export type TopicListSource = (typeof TOPIC_LIST_SOURCES)[number]
export type TopicListLayout = (typeof TOPIC_LIST_LAYOUTS)[number]
export type TopicOpenFrom = (typeof TOPIC_OPEN_FROM)[number]
export type TopicItemKind = (typeof TOPIC_ITEM_KINDS)[number]

const LIST = 'topic_list_view'
const OPEN = 'topic_open'
const ITEM = 'topic_item_open'

let allow = new Set<string>()
let subs = new Map<string, Set<string>>()
let allowKey = ''

export function resetTopicAllowlist() {
  allow = new Set()
  subs = new Map()
  allowKey = ''
}

const isSlug = (value: unknown): value is string => typeof value === 'string' && TOPIC_SLUG.test(value)

function stepSlugs(steps: unknown): string[] {
  if (!Array.isArray(steps)) return []
  const out: string[] = []
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue
    const slug = (step as { slug?: unknown }).slug
    if (isSlug(slug)) out.push(slug)
  }
  return out
}

/** Top-level slugs from a public topic list. Steps are not included. A payload with no slug
 * (the older list, or a detail) is ignored so it cannot wipe a list already remembered. */
export function rememberTopicCatalog(body: unknown): boolean {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { items?: unknown }).items)) return false
  const items = (body as { items: unknown[] }).items
  const topics: string[] = []
  const nextSubs = new Map<string, Set<string>>()
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const slug = (item as { slug?: unknown }).slug
    if (!isSlug(slug)) continue
    topics.push(slug)
    nextSubs.set(slug, new Set(stepSlugs((item as { steps?: unknown }).steps)))
  }
  if (!topics.length) return false
  const key = topics.join('\n') + '\n' + [...nextSubs].map(([topic, children]) => `${topic}:${[...children].join(',')}`).join('\n')
  if (key === allowKey) return true
  allowKey = key
  allow = new Set(topics)
  subs = nextSubs
  return true
}

/** Remember a catalog only from the public list, not from `?id=` detail. */
export function rememberTopicCatalogFromUrl(url: string, body: unknown): boolean {
  let parsed: URL
  try { parsed = new URL(url, 'https://site.example') } catch { return false }
  if (parsed.pathname !== '/api/public/topics' || parsed.searchParams.has('id')) return false
  return rememberTopicCatalog(body)
}

function allowedTopic(value: unknown): value is string {
  return isSlug(value) && allow.has(value)
}

/** A top-level slug from the remembered public list, or null. Subfolders and unknown ids are null. */
export function catalogTopic(value: unknown): string | null {
  return allowedTopic(value) ? value : null
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
}

/** 1-based index in a short on-screen list. Strings come from data attributes. 0 is not a position. */
function index(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^[1-9]\d{0,2}$/.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(n) || n < 1 || n > 999) return null
  return n
}

/** A label safe to store. Blank, an address, or a run of digits that could be a QQ number is omitted. */
function safeText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.includes('@') || /\d{5,}/.test(text)) return null
  return clip(text)
}

function event(name: string, data: AnalyticsData): AnalyticsEvent | null {
  if (Object.keys(data).length > 7 || typeof data.is_admin !== 'boolean') return null
  return { name, data }
}

function flag(value: unknown): boolean | null {
  if (value === true || value === 'true') return true
  if (value === false || value === 'false') return false
  return null
}

/** `/topics` with no `id`. `/topics?id=` is the old detail alias, not the folder list. */
export function isTopicListHref(href: string): boolean {
  let url: URL
  try { url = new URL(href, 'https://site.example') } catch { return false }
  const path = url.pathname.length > 1 && url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname
  return path === '/topics' && !url.searchParams.has('id')
}

export function topicListViewEvent(source: unknown, layout: unknown, isAdmin?: unknown): AnalyticsEvent | null {
  if (!oneOf(source, TOPIC_LIST_SOURCES) || !oneOf(layout, TOPIC_LIST_LAYOUTS)) return null
  return event(LIST, { source, layout, is_admin: isAdminFlag(isAdmin) })
}

/** A nav click whose href is the topic list. The drawer is `mobile`; the header and sidebar are `desktop`. */
export function topicListViewForHref(href: string, layout: unknown, isAdmin?: unknown): AnalyticsEvent | null {
  if (!isTopicListHref(href)) return null
  return topicListViewEvent('nav', layout, isAdmin)
}

export function topicOpenEvent(input: { topic: unknown; sub?: unknown; from: unknown }, isAdmin?: unknown): AnalyticsEvent | null {
  if (!allowedTopic(input.topic) || !oneOf(input.from, TOPIC_OPEN_FROM)) return null
  const data: AnalyticsData = { topic: input.topic, from: input.from, is_admin: isAdminFlag(isAdmin) }
  if (input.sub != null && input.sub !== '') {
    if (typeof input.sub !== 'string' || !subs.get(input.topic)?.has(input.sub)) return null
    data.sub = input.sub
  }
  return event(OPEN, data)
}

export function topicItemOpenEvent(input: { topic: unknown; kind: unknown; isPick: unknown; rank: unknown; title?: unknown; category?: unknown }, isAdmin?: unknown): AnalyticsEvent | null {
  if (!allowedTopic(input.topic) || !oneOf(input.kind, TOPIC_ITEM_KINDS)) return null
  const picked = flag(input.isPick)
  const rank = index(input.rank)
  if (picked === null || rank === null) return null
  const title = safeText(input.title)
  const category = safeText(input.category)
  return event(ITEM, {
    topic: input.topic, kind: input.kind, is_pick: picked, ...(title ? { title } : {}), ...(category ? { category } : {}), rank, is_admin: isAdminFlag(isAdmin),
  })
}

export type TopicTrackFields = {
  track?: string
  topic?: string
  sub?: string
  from?: string
  kind?: string
  pick?: string
  rank?: string
  title?: string
  category?: string
}

type TrackAttrs = Record<`data-${string}`, string>

/** Attributes for a link that enters a folder (#793). `topic` is the slug in the link; one not on the
 * remembered public list sends nothing. */
export function topicOpenTrack(topic: string, from: TopicOpenFrom, sub = ''): TrackAttrs {
  return { 'data-topic-track': 'open', 'data-topic': topic, 'data-topic-from': from, ...(sub ? { 'data-topic-sub': sub } : {}) }
}

/** Attributes for a row inside a folder. `rank` is its 1-based place in the list on screen. */
export function topicItemTrack(input: { topic: string; kind: TopicItemKind; isPick: boolean; rank: number; title?: string; category?: string }): TrackAttrs {
  return {
    'data-topic-track': 'item', 'data-topic': input.topic, 'data-topic-kind': input.kind, 'data-topic-pick': String(input.isPick), 'data-topic-rank': String(input.rank),
    ...(input.title ? { 'data-topic-title': input.title } : {}), ...(input.category ? { 'data-topic-category': input.category } : {}),
  }
}

/** One click marked with `data-topic-track`. Unknown tracks and values are dropped. */
export function topicEventFromTrack(fields: TopicTrackFields, isAdmin?: unknown): AnalyticsEvent | null {
  switch (fields.track) {
    case 'open': return topicOpenEvent({ topic: fields.topic, sub: fields.sub, from: fields.from }, isAdmin)
    case 'item': return topicItemOpenEvent({ topic: fields.topic, kind: fields.kind, isPick: fields.pick, rank: fields.rank, title: fields.title, category: fields.category }, isAdmin)
    default: return null
  }
}

function trackFields(element: Element): TopicTrackFields {
  const data = (element as HTMLElement).dataset
  return {
    track: data.topicTrack, topic: data.topic, sub: data.topicSub, from: data.topicFrom, kind: data.topicKind,
    pick: data.topicPick, rank: data.topicRank, title: data.topicTitle, category: data.topicCategory,
  }
}

/** Clicks on `[data-topic-track]` anywhere in the app: folder links (`open`) and the rows inside a folder (`item`). */
export function onTopicTrackClick(event: { target: EventTarget | null }) {
  const target = event.target
  const start = typeof Element !== 'undefined' && target instanceof Element ? target : null
  const node = start?.closest?.('[data-topic-track]')
  if (!node) return
  report(topicEventFromTrack(trackFields(node), usageAdmin()))
}

type TrackHost = Pick<Document, 'addEventListener'> & { __qqbotTopicTrack?: boolean }

export function installTopicClickTracking(target?: TrackHost) {
  const host = (target ?? (typeof document === 'undefined' ? undefined : document)) as TrackHost | undefined
  if (!host || host.__qqbotTopicTrack) return
  host.__qqbotTopicTrack = true
  host.addEventListener('click', onTopicTrackClick as EventListener)
}
