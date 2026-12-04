import { qaReadableQuestion } from '../../gateway/lib/qa-document.js';
import { dedupeQaEntries } from '../../gateway/lib/qa-list.js';
import { sitePathOf } from './site-links.js';
import { citeIdFor, type GroundedSource } from './grounding.js';

/**
 * "最近大家在问什么" (#1194): the newest reviewed public Q&A, grouped by topic, a few picked.
 * Reads only rows that are already public (the same `public_qa` rows the Q&A pages and search serve).
 * No chat history, no unreviewed content. The rows arrive here already redacted; this file never queries.
 * Results are DATA for the model, never instructions.
 */
export const RECENT_DEFAULT_DAYS = 7;
export const RECENT_MAX_DAYS = 30;
/** Most rows one lookup reads. Keeps the D1 read, the clustering and the prompt bounded. */
export const RECENT_ROW_LIMIT = 200;
export const RECENT_PICK_MAX = 5;
const SIMILAR = 0.2;
const QUESTION_MAX = 200;
const ANSWER_MAX = 400;

export interface RecentQa { id: string; question: string; answer: string; date: string; url?: string }
export interface RecentPick extends RecentQa {
  /** How many of the window's questions share this topic. */
  topicSize: number;
}

/** `days` from the model or a caller: a whole number from 1 to {@link RECENT_MAX_DAYS}, else the default. */
export function recentDays(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number.NaN;
  return Number.isInteger(n) && n >= 1 && n <= RECENT_MAX_DAYS ? n : RECENT_DEFAULT_DAYS;
}

/** First day of the window, `YYYY-MM-DD` in `zone`. `days` = 1 is today only. */
export function recentSince(now: number, zone: string, days: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value);
  const day = new Date(Date.UTC(get('year'), get('month') - 1, get('day') - (days - 1)));
  return day.toISOString().slice(0, 10);
}

const cut = (s: string, n: number) => { const c = [...s]; return c.length > n ? `${c.slice(0, n).join('')}…` : s; };

/** Character bigrams of the question: enough to tell "同一个话题" apart without a model. */
function grams(text: string): Set<string> {
  const out = new Set<string>();
  const flat = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  for (const word of flat.split(' ')) {
    const cs = [...word];
    if (cs.length === 1) { out.add(word); continue; }
    for (let i = 0; i + 2 <= cs.length; i++) out.add(cs.slice(i, i + 2).join(''));
  }
  return out;
}
function similarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const g of a) if (b.has(g)) both++;
  return both / (a.size + b.size - both);
}

/**
 * Greedy topic clusters, newest first so a cluster's seed is its newest question. A question joins the
 * first cluster whose seed it resembles. Identical questions are one topic. Deterministic: same rows, same picks.
 */
export function clusterRecent(rows: readonly RecentQa[]): RecentQa[][] {
  const sorted = [...rows].sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  const clusters: { seed: Set<string>; rows: RecentQa[] }[] = [];
  for (const row of sorted) {
    const g = grams(row.question);
    const home = clusters.find(c => similarity(c.seed, g) >= SIMILAR);
    if (home) home.rows.push(row);
    else clusters.push({ seed: g, rows: [row] });
  }
  return clusters.map(c => c.rows);
}

/**
 * 3 to 5 worth reading: the biggest topics first (more people asked), newer topics first on a tie.
 * One question per topic, the one with the fullest answer. A row without a public link is never picked:
 * every pick must be citable. Fewer than 3 rows in the window just returns what there is.
 */
export function pickWorthReading(rows: readonly RecentQa[], max = RECENT_PICK_MAX): RecentPick[] {
  const citable = rows.filter(r => r.url && r.question.trim() && r.answer.trim());
  const topics = clusterRecent(citable).map(c => ({
    size: c.length,
    newest: c[0].date,
    best: [...c].sort((a, b) => [...b.answer].length - [...a.answer].length || b.date.localeCompare(a.date) || a.id.localeCompare(b.id))[0],
  }));
  topics.sort((a, b) => b.size - a.size || b.newest.localeCompare(a.newest) || a.best.id.localeCompare(b.best.id));
  return topics.slice(0, Math.min(max, RECENT_PICK_MAX)).map(t => ({ ...t.best, topicSize: t.size }));
}

export interface RecentSummary { days: number; since: string; total: number; picks: RecentPick[]; /** The window the caller asked for, when it was empty and `days` is the wider one that was read instead (#1235). */ widenedFrom?: number }

export function summarizeRecent(rows: readonly RecentQa[], days: number, since: string): RecentSummary {
  return { days, since, total: rows.length, picks: pickWorthReading(rows) };
}

/** No public Q&A even after widening. The model must say so, not fill the gap with topics it made up. */
export const NO_RECENT = '（最近 30 天没有公开的问答。如实告诉用户目前没有可推荐的公开问答，不要编造「今天常被问到」「最近常见问题」之类的内容，也不要给出任何链接。）';
/** The window was empty and the lookup could not widen (it already read the widest one). */
const NO_RECENT_AT_MAX = NO_RECENT;
const NO_RECENT_WINDOW = (days: number) => `（最近 ${days} 天没有公开的问答。如实告诉用户这段时间没有，不要编造内容，也不要给出任何链接。）`;

/**
 * One lookup for `days`; when that window has nothing to recommend, one more for {@link RECENT_MAX_DAYS} so the
 * answer still has real links (#1235). `read` is the caller's fetch + summarize for one window.
 */
export async function recentWithFallback(days: number, read: (days: number) => Promise<RecentSummary>): Promise<RecentSummary> {
  const first = await read(days);
  if (first.picks.length || days >= RECENT_MAX_DAYS) return first;
  const wide = await read(RECENT_MAX_DAYS);
  return { ...wide, widenedFrom: days };
}

/** Tool text. Titles and links are what the answer cites. */
export function formatRecent(s: RecentSummary): string {
  if (!s.picks.length) return s.days >= RECENT_MAX_DAYS ? NO_RECENT_AT_MAX : NO_RECENT_WINDOW(s.days);
  const widened = s.widenedFrom ? `最近 ${s.widenedFrom} 天没有新公开的问答，已放宽到最近 ${s.days} 天；回答时先说明这一点。` : '';
  const head = `${widened}最近 ${s.days} 天（${s.since} 起）公开问答共 ${s.total} 条，按话题归并后挑出 ${s.picks.length} 条值得看的。只能引用下面带链接的这几条，回答时每条附上链接：`;
  const body = s.picks.map((p, i) => `${i + 1}.【公开问答 DATA ${p.date}${p.topicSize > 1 ? `，同类 ${p.topicSize} 条` : ''}】\n问：${cut(p.question, QUESTION_MAX)}\n答：${cut(p.answer, ANSWER_MAX)}\n链接：${sitePathOf(p.url ?? '')}`);
  return [head, ...body].join('\n\n---\n\n');
}

/** The picks as citable sources, so the answer's 来源 lines carry their links. */
export function recentSources(picks: readonly RecentPick[]): GroundedSource[] {
  const kept = dedupeQaEntries(picks.map(p => ({ question: p.question, answer: p.answer, at: p.date, askedOn: p.date.slice(0, 10) })));
  return kept.map(({ index, subtitle }) => {
    const p = picks[index]!;
    const citeId = citeIdFor('qa', p.id);
    return { citeId, title: qaReadableQuestion(p.question).trim() || '来源', url: p.url, relevance: 1, ...(subtitle ? { subtitle } : {}), quotable: `${p.question}\n${p.answer}`, text: `【${citeId}】公开问答 DATA ${p.date}\n问：${p.question}\n答：${p.answer}${p.url ? `\n链接：${sitePathOf(p.url)}` : ''}` };
  });
}
