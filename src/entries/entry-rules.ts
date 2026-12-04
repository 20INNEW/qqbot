/**
 * Entry types, statuses and validation (#218), Node-free so the group Worker's cloud distill job (#334 第 3 项)
 * validates with the same rules as EntryStore. store.ts re-exports all of it.
 */
export const ENTRY_TYPES = ['method', 'concept', 'comparison', 'link', 'career', 'industry', 'discussion'] as const;
export type EntryType = typeof ENTRY_TYPES[number];
export const ENTRY_STATUSES = ['draft', 'published', 'hidden'] as const;
export type EntryStatus = typeof ENTRY_STATUSES[number];

export interface EntryInput {
  id?: string;
  title: string;
  conclusion: string;
  points: string[];
  type: EntryType;
  discussion?: { sides: { label: string; reasons: string[] }[]; consensus: string } | null;
  topicId?: string | null;
  step?: number | null;
  asOf: string;
  mayExpire: boolean;
  sourceIds: string[];
  relatedIds?: string[];
}
export interface Entry extends Required<Omit<EntryInput, 'discussion' | 'topicId' | 'step'>> {
  id: string;
  discussion: EntryInput['discussion'];
  topicId: string | null;
  step: number | null;
  status: EntryStatus;
  featured: boolean;
  createdAt: string;
  updatedAt: string;
  revisions: { at: string; summary: string }[];
}

const SOURCE_ID = /^[0-9a-f]{24}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Character limits (code points), shared with the admin editor (#228). */
export const ENTRY_LIMITS = { title: 80, conclusion: 300, points: 12, point: 300 } as const;
export function validateEntry(e: EntryInput) {
  const text = (s: unknown, max: number) => typeof s === 'string' && s.trim() === s && s.length >= 1 && [...s].length <= max;
  if (!text(e.title, ENTRY_LIMITS.title) || !text(e.conclusion, ENTRY_LIMITS.conclusion)) throw new Error('entry title or conclusion invalid');
  if (!Array.isArray(e.points) || e.points.length > ENTRY_LIMITS.points || !e.points.every(p => text(p, ENTRY_LIMITS.point))) throw new Error('entry points invalid');
  if (!ENTRY_TYPES.includes(e.type)) throw new Error('entry type invalid');
  if ((e.type === 'discussion') !== !!e.discussion) throw new Error('discussion fields belong to discussion entries only');
  if (e.discussion && (!Array.isArray(e.discussion.sides) || e.discussion.sides.length < 2 || e.discussion.sides.length > 4
    || !e.discussion.sides.every(s => text(s.label, 40) && Array.isArray(s.reasons) && s.reasons.length <= 8 && s.reasons.every(r => text(r, 300)))
    || (e.discussion.consensus !== '' && !text(e.discussion.consensus, 300)))) throw new Error('discussion invalid');
  if (!DAY.test(e.asOf) || new Date(`${e.asOf}T00:00:00Z`).toISOString().slice(0, 10) !== e.asOf) throw new Error('asOf must be YYYY-MM-DD');
  if (!Array.isArray(e.sourceIds) || !e.sourceIds.length || !e.sourceIds.every(id => SOURCE_ID.test(id))) throw new Error('an entry needs public Q&A sources');
  if (e.step != null && (e.topicId == null || !Number.isSafeInteger(e.step) || e.step < 0)) throw new Error('step needs a topic');
}

