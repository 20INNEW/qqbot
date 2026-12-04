// 话题卡片 (#1395): a `show_topic_card { topicId }` call shows one public topic. The id is `topic_folders.id`, the same
// value as the slug in /topics/<slug> (gateway/worker/public-entries-route.js). Pure: the card model and redaction;
// the arguments are checked in card-tools.ts.
import type { PublicEntry, TopicSummary } from '@/types'
import { entryHref, topicPageHref } from '../route.ts'
import { excerpt, publicText } from '../present.ts'

export const TOPIC_CARD_ENTRIES = 3

export type TopicCardEntry = { id: string; title: string; summary: string; href: string }
export type TopicCardModel = { slug: string; id: string; name: string; intro: string; href: string; total: number; entries: TopicCardEntry[] }

/** The topic of this id, or null when it does not exist or was taken offline (the list only has public ones). */
export const findTopic = (topics: readonly TopicSummary[], topicId: string) => topics.find(t => t.id === topicId) ?? null

/** All text goes through the public redaction before it is shortened (email, phone, 5+ digit runs). */
export function topicCardModel(topic: TopicSummary, entries: readonly PublicEntry[]): TopicCardModel {
  return {
    slug: topic.slug, id: topic.id, name: publicText(topic.name), intro: excerpt(topic.intro, 80), href: topicPageHref(topic.slug), total: topic.entryCount ?? 0,
    entries: entries.slice(0, TOPIC_CARD_ENTRIES).map(e => ({ id: e.id, title: excerpt(e.title, 40), summary: excerpt(e.conclusion, 70), href: entryHref(e.id, e.path) })),
  }
}

export const topicCardLabel = (m: Pick<TopicCardModel, 'name' | 'total'>) => `话题：${m.name}，${m.total} 个公开答案`
