import type { Conversation, PublicKnowledge, PublicMessage } from './projection-core.js';
import { presentAlias, presentMessage, presentPublicText, type NicknameMaps } from './nicknames.js';
import { qaListSubtitle } from '../../gateway/lib/qa-list.js';

/**
 * Per-viewer presentation of public responses (#214). Applied after the shared public bundle
 * is queried, so caching and review stay viewer-independent.
 */
export function presentConversation<T extends Conversation>(c: T, maps: NicknameMaps, original: boolean): T {
  const p = (m: PublicMessage) => presentMessage(m, maps, original);
  let next = (c.kind === 'qa'
    ? { ...c, question: p(c.question), answer: presentMessage(c.answer, maps, original, presentAlias(c.question, maps)), ...(c.context ? { context: c.context.map(p) } : {}) }
    : { ...c, message: p(c.message) }) as T;
  // The subtitle was built before nicknames were swapped. Rebuild the opening from the text this viewer sees.
  const prior = c.kind === 'qa' ? c.listSubtitle : undefined;
  if (next.kind === 'qa' && prior) {
    const subtitle = qaListSubtitle(prior.slice(0, 10), next.answer.text);
    if (subtitle) next = { ...next, listSubtitle: subtitle };
    else {
      const { listSubtitle: _dropped, ...rest } = next;
      next = rest as T;
    }
  }
  const topic = (next as T & { topic?: { name?: string } }).topic;
  if (!topic || typeof topic.name !== 'string') return next;
  return { ...next, topic: { ...topic, name: presentPublicText(topic.name, maps, original) } };
}
export function presentKnowledge(k: PublicKnowledge, maps: NicknameMaps, original: boolean): PublicKnowledge {
  const f = (text: string) => presentPublicText(text, maps, original);
  return { ...k, topic: f(k.topic), summary: f(k.summary) };
}
export function presentPage<T, U extends { items: T[] }>(body: U, f: (item: T) => T): U {
  return { ...body, items: body.items.map(f) };
}
