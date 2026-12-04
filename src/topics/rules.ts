/**
 * Topic catalog rules shared by the origin store (`store.ts`, node:sqlite) and the Worker's D1 store
 * (`gateway/worker/topic-store.js`, #735). No Node-only imports: the Worker loads this file.
 * Error messages are the contract `topicFailure` maps to 400 / 404.
 */

/** Same shape as `src/entries/public.ts` TOPIC_ID. Slugs are the public whitelist (#534). */
export const TOPIC_ID = /^[a-z0-9-]{1,40}$/;
export const QA_ID = /^[0-9a-f]{24}$/;
export const KNOWLEDGE_ID = /^[A-Za-z0-9-]{1,64}$/;

/** #1334: the public filter value for answers in no folder; no folder may take it (src/entries/topic-place.ts). */
export const RESERVED_TOPIC_ID = 'unclassified';
/** A folder id a catalog may create: the slug shape, minus the reserved id. */
export const isFolderId = (id: unknown): id is string => typeof id === 'string' && TOPIC_ID.test(id) && id !== RESERVED_TOPIC_ID;

const chars = (s: string) => [...s].length;

export function topicText(name: string, intro: string): void {
  if (typeof name !== 'string' || name.trim() !== name || chars(name) < 1 || chars(name) > 40) throw new Error('topic name invalid');
  if (typeof intro !== 'string' || chars(intro) > 300) throw new Error('topic intro invalid');
}

export function normalizeTags(tags: string[] | undefined): string[] {
  if (tags === undefined) return [];
  if (!Array.isArray(tags) || tags.length > 3) throw new Error('a topic assignment has at most 3 tags');
  const out: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== 'string' || raw.trim() !== raw || chars(raw) < 1 || chars(raw) > 16 || /[\s,]/.test(raw)) throw new Error('topic tag invalid');
    if (out.includes(raw)) throw new Error('topic tag duplicated');
    out.push(raw);
  }
  return out;
}

export function assignmentContentId(kind: unknown, contentId: string): void {
  if (kind !== 'qa' && kind !== 'knowledge') throw new Error('assignment kind invalid');
  if (kind === 'qa' ? !QA_ID.test(contentId) : !KNOWLEDGE_ID.test(contentId)) throw new Error('assignment content id invalid');
}

const KNOWN_BAD = new Set([
  'topic order invalid', 'only top-level folders merge', 'topic merge target', 'topic patch empty',
  'topic name invalid', 'topic intro invalid', 'topic folders are only two levels deep',
  'primary topic must be a top-level folder', 'subfolder is not in that topic',
  'assignment kind invalid', 'assignment content id invalid', 'assignment subfolder invalid',
  'assignment status invalid', 'assignment source invalid', 'a human assignment is applied',
  'a human assignment has no model', 'a topic assignment has at most 3 tags', 'topic tag invalid', 'topic tag duplicated',
]);

export const TOPIC_BAD = { status: 400, body: { error: '话题参数不正确' } } as const;
export const TOPIC_MISSING = { status: 404, body: { error: '话题不存在' } } as const;

/** Known catalog mistakes are 400/404. Anything else is null, so the caller answers 503
 * without turning a database failure into “参数不正确”. */
export function topicFailure(error: unknown): typeof TOPIC_BAD | typeof TOPIC_MISSING | null {
  const message = error instanceof Error ? error.message : '';
  if (message === 'topic missing' || message === 'parent topic missing' || message === 'assignment missing') return TOPIC_MISSING;
  if (KNOWN_BAD.has(message) || message.startsWith('invalid topic ') || message.startsWith('topic exists ') || message.startsWith('no child id ')) return TOPIC_BAD;
  return null;
}
