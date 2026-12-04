import type { PublicInterview } from '../forms/interview-shape.js';
import type { PublicEntry } from '../entries/public-types.js';

/**
 * Interview pages and the knowledge base (#224): which entries a question is about, and which
 * questions come up in several interviews. Pure and deterministic; inputs are already public
 * (published interviews, visitor-visible entries), and outputs carry only question text and entry ids.
 */
export type EntryRef = { id: string; title: string; type: PublicEntry['type'] };
type Matchable = Pick<PublicEntry, 'id' | 'title' | 'conclusion' | 'points' | 'type'>;

// Leading "1.", "（2）", "Q3:", "第4题", "一、" and the like.
const N = '[0-9一二三四五六七八九十]+';
const NUMBERING = new RegExp(String.raw`^\s*(?:第\s*${N}\s*[题问]\s*[.、:：)）]?|${N}\s*(?:\.(?!\d)|[、:：)）])|[(（]\s*${N}\s*[)）]|q\s*[0-9]+\s*[.、:：)）]?)\s*`, 'iu');
export const stripNumbering = (text: string) => text.trim().replace(NUMBERING, '').trim();

/** Comparison key: numbering, punctuation and whitespace removed, case and width folded. */
export const normalizeQuestion = (text: string) => stripNumbering(text.normalize('NFKC')).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// Question words that say nothing about the topic.
const STOP = new Set(['什么', '怎么', '如何', '为什', '一下', '介绍', '哪些', '哪几', '区别', '是否', '可以', '这个', '那个', '一个', '你的', '我们', '你们', '的话', '说说', '讲讲', '谈谈', '示例', 'the', 'and', 'of', 'vs']);

/** Topic tokens: Latin/digit words and Han character bigrams, so Chinese needs no segmenter. */
export function tokens(text: string): Set<string> {
  const out = new Set<string>();
  const folded = text.normalize('NFKC').toLowerCase();
  for (const w of folded.match(/[a-z0-9][a-z0-9+#]*/g) ?? []) if (w.length >= 2 && !STOP.has(w)) out.add(w);
  for (const run of folded.match(/\p{Script=Han}+/gu) ?? []) {
    const chars = [...run];
    for (let i = 0; i + 1 < chars.length; i++) { const g = chars[i] + chars[i + 1]; if (!STOP.has(g)) out.add(g); }
  }
  return out;
}
const overlap = (a: Set<string>, b: Set<string>) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n; };

export const RELATED_MIN_SCORE = 0.4;
/** Score: how much of the entry title the question covers (the entry's subject), plus how much of
 * the question the whole entry covers. At least two shared title tokens, so one common word such
 * as "项目" never links an unrelated entry. Ties go to the entry listed first. */
export function relatedEntries(question: string, entries: Matchable[], limit = 2): EntryRef[] {
  const q = tokens(question);
  if (!q.size) return [];
  return entries.map((e, order) => {
    const title = tokens(e.title), body = tokens([e.title, e.conclusion, ...e.points].join('\n'));
    const shared = overlap(q, title);
    const score = title.size ? 0.6 * shared / title.size + 0.4 * overlap(q, body) / q.size : 0;
    return { e, order, shared, score };
  }).filter(s => s.shared >= 2 && s.score >= RELATED_MIN_SCORE)
    .sort((a, b) => b.score - a.score || a.order - b.order).slice(0, limit)
    .map(({ e }) => ({ id: e.id, title: e.title, type: e.type }));
}

/** Related entries per question index of one interview; questions without a match are left out. */
export function relatedByQuestion(questions: string[], entries: Matchable[]): Record<number, EntryRef[]> {
  const out: Record<number, EntryRef[]> = {};
  questions.forEach((text, i) => { const hit = relatedEntries(text, entries); if (hit.length) out[i] = hit; });
  return out;
}

const bigrams = (key: string) => { const c = [...key], out = new Set<string>(); for (let i = 0; i + 1 < c.length; i++) out.add(c[i] + c[i + 1]); return out; };
const jaccard = (a: Set<string>, b: Set<string>) => { const n = overlap(a, b); return n / (a.size + b.size - n || 1); };

export const RECURRING_SIMILARITY = 0.6;
export const RECURRING_LIMIT = 8;
export type RecurringQuestion = { text: string; count: number; entry: EntryRef | null };
/**
 * Questions asked in at least two interviews. Questions are grouped when their normalised text is
 * equal or their character bigrams overlap by `RECURRING_SIMILARITY` (Jaccard); each interview
 * counts once per group. The first phrasing seen (interviews newest first) names the group; very
 * short ones (under five characters, such as "自我介绍") are skipped. Most interviews first, then first seen.
 */
export function recurringQuestions(interviews: Pick<PublicInterview, 'id' | 'questions'>[], entries: Matchable[], limit = RECURRING_LIMIT): RecurringQuestion[] {
  const groups: { text: string; key: string; grams: Set<string>; ids: Set<string> }[] = [];
  const byKey = new Map<string, (typeof groups)[number]>();
  for (const interview of interviews) for (const raw of interview.questions) {
    const key = normalizeQuestion(raw);
    if ([...key].length < 5) continue;
    let group = byKey.get(key);
    if (!group) {
      const grams = bigrams(key);
      group = groups.find(g => jaccard(grams, g.grams) >= RECURRING_SIMILARITY);
      if (!group) { group = { text: [...stripNumbering(raw)].slice(0, 160).join(''), key, grams, ids: new Set() }; groups.push(group); }
      byKey.set(key, group);
    }
    group.ids.add(interview.id);
  }
  return groups.map((g, order) => ({ g, order })).filter(({ g }) => g.ids.size >= 2)
    .sort((a, b) => b.g.ids.size - a.g.ids.size || a.order - b.order).slice(0, limit)
    .map(({ g }) => ({ text: g.text, count: g.ids.size, entry: relatedEntries(g.text, entries, 1)[0] ?? null }));
}
