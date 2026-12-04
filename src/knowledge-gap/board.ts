/**
 * #1201: the weekly knowledge-gap leaderboard. Pure: signals in, at most 20 topics out. Nothing here reads a store
 * or a clock. Every signal text is already redacted by the caller (redactPhrase); the board never carries a number,
 * a nickname or an original question.
 */
import { cleanGapText } from "../knowledge-gaps.js";
import { GAP_CHANNELS, type GapChannel } from "./channels.js";
import { CLUSTER_THRESHOLD, clusterVectors } from "./vector.js";

import { looksPrivate, maskDigitRuns, replaceLabeledIds, replaceQqIds } from "../redaction.js";

export type { GapChannel };
export { GAP_CHANNELS };
export type GapKind = "missing_content" | "retrieval";

/** One redacted phrase and how often it happened. `retrieved`: the site held matching content, the answer failed anyway. */
export interface GapSignal {
  channel: GapChannel;
  text: string;
  n: number;
  retrieved?: boolean;
}

/** What on the site already answers a gap: a featured entry (essence), another knowledge entry, or a public Q&A. */
export type CoverSource = "essence" | "entry" | "qa";

export interface GapTopic {
  rank: number;
  topic: string;
  kind: GapKind;
  count: number;
  score: number;
  samples: string[];
  /** Channels that fed this topic, in GAP_CHANNELS order. Empty only when a row was built before #1694. */
  channels: GapChannel[];
  /** For a retrieval topic, the kind of site content that covers it ("" for missing content or when only a flag said so). */
  coveredBy: CoverSource | "";
  /** Distinct phrasings merged into the topic. */
  variants: number;
  clusterBy: "keyword" | "vector";
}

export interface BoardOptions {
  /** bge-m3 vector per redacted phrase. Without it the board clusters by keyword and alias as before. */
  vectors?: ReadonlyMap<string, readonly number[]>;
  /** Per redacted phrase: the site content that covers it (already past the coverage threshold). */
  covers?: ReadonlyMap<string, { source: CoverSource }>;
}

/**
 * Group unanswered > web failure > search zero (#1201). A partial miss weighs less than a full miss on the same
 * side (#1694): group_partial_miss 2, web_partial_miss 1. Do not fold partial misses into no_answer.
 */
export const CHANNEL_WEIGHT: Record<GapChannel, number> = {
  group_unanswered: 3, group_reask: 3, group_partial_miss: 2, web_no_answer: 2, web_partial_miss: 1, search_zero: 1,
};
/** A near-duplicate re-ask by the same person counts this much on top of the plain weight. */
export const REASK_BONUS = 1.5;
export const TOP = 20;
export const MAX_SAMPLES = 3;
/** A topic that matched no alias must have been asked this often (across channels) to make the list. */
export const MIN_UNALIASED_COUNT = 2;
const SAMPLE_CHARS = 40;

/** Topic keywords and aliases (first version, hand kept). Keys are NFKC-normalized lowercase. */
export const TOPIC_ALIASES: ReadonlyArray<{ topic: string; words: readonly string[] }> = [
  { topic: "简历", words: ["简历", "resume", "cv", "履历"] },
  { topic: "面试", words: ["面试", "面经", "interview", "八股"] },
  { topic: "实习", words: ["实习", "intern", "internship"] },
  { topic: "校招", words: ["校招", "秋招", "春招", "应届", "校园招聘"] },
  { topic: "内推", words: ["内推", "referral", "内部推荐"] },
  { topic: "薪资", words: ["薪资", "工资", "薪水", "offer", "salary", "package", "年包"] },
  { topic: "算法刷题", words: ["算法", "刷题", "leetcode", "力扣", "lc", "dp", "动态规划"] },
  { topic: "系统设计", words: ["系统设计", "system design", "架构设计"] },
  { topic: "大模型与 AI", words: ["大模型", "llm", "gpt", "agent", "rag", "prompt", "提示词", "claude", "deepseek"] },
  { topic: "签证与身份", words: ["签证", "visa", "h1b", "opt", "绿卡", "sponsor", "工签"] },
  { topic: "转码", words: ["转码", "转行", "bootcamp", "自学"] },
  { topic: "读研与留学", words: ["读研", "留学", "申请", "研究生", "硕士", "phd", "文书", "套磁"] },
  { topic: "行为面试", words: ["行为面", "behavioral", "star", "自我介绍"] },
  { topic: "夹夹使用", words: ["夹夹", "机器人", "bot", "指令", "怎么用"] },
];

/** NFKC, lower case, punctuation and symbols to a space, spaces collapsed. */
export function normalize(raw: string): string {
  return raw.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\p{Cc}]+/gu, " ").replace(/\s+/g, " ").trim();
}

const URL_LIKE = /(?:https?:\/\/|www\.)\S+/gi;
const QQ_CQ = /\[(?:CQ:|图片|表情)[^\]]*\]/g;

/**
 * Redact one phrase for the board: NFKC first (so full-width digits and @ are caught), then links and CQ codes are removed
 * and the shared rule (src/redaction.ts, #1258) blanks mentions, e-mails, QQ numbers and runs of 5+ digits. Null when nothing useful is left or the phrase still looks like it
 * carries an identifier. Shortened to SAMPLE_CHARS characters.
 */
export function redactPhrase(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.normalize("NFKC")
    .replace(URL_LIKE, " ").replace(QQ_CQ, " ");
  // Number-shaped parts (a QQ keyword with its number, an @ piece, a digit run, dates kept) go by the one shared rule
  // (src/redaction.ts) with this board's replacement, a space. A spelled-out address or 微信号 cannot be cut out cleanly
  // ("demo.user(at)example.com" would leave "demo."), so a phrase that still looks private after that is dropped whole.
  const text = maskDigitRuns(replaceLabeledIds(replaceQqIds(cleaned, " "), " ").replace(/[^\s@]*@\S*/g, " "), " ").replace(/\s+/g, " ").trim();
  if (!text || looksPrivate(text)) return null;
  // The read side's rule (cleanGapText, #1243/#1247) is the gate, so nothing is written that it would drop on the way out.
  const safe = cleanGapText(text, SAMPLE_CHARS);
  if (!safe) return null;
  const chars = [...safe];
  if (chars.filter((c) => /[\p{L}\p{N}]/u.test(c)).length < 2) return null;
  return chars.slice(0, SAMPLE_CHARS).join("");
}

/** Aliases the phrase matches, longest keyword first. ASCII words match on word boundaries, others by substring. */
export function matchTopic(normalized: string): string | null {
  let best: { topic: string; len: number } | null = null;
  for (const { topic, words } of TOPIC_ALIASES) {
    for (const word of words) {
      const hit = /^[a-z0-9 ]+$/.test(word)
        ? new RegExp(`(?:^|[^a-z0-9])${word}(?:$|[^a-z0-9])`).test(normalized)
        : normalized.includes(word);
      if (hit && (!best || word.length > best.len)) best = { topic, len: word.length };
    }
  }
  return best?.topic ?? null;
}

/** Fallback cluster key for a phrase no alias covers: its first characters, so close variants fall together. */
function looseKey(normalized: string): string {
  return [...normalized.replace(/\s/g, "")].slice(0, 8).join("");
}

interface Cluster {
  topic: string; aliased: boolean; count: number; score: number; retrieved: number;
  samples: Map<string, number>; covers: Map<CoverSource, number>; channels: Set<GapChannel>;
}

/** One distinct redacted phrase with everything the signals said about it. */
interface Phrase { text: string; norm: string; alias: string | null; count: number; score: number; retrieved: number; channels: Set<GapChannel> }

function phrasesOf(signals: readonly GapSignal[]): Phrase[] {
  const byText = new Map<string, Phrase>();
  for (const signal of signals) {
    const text = redactPhrase(signal.text);
    const n = Number.isFinite(signal.n) ? Math.floor(signal.n) : 0;
    if (!text || n < 1) continue;
    const norm = normalize(text);
    if (!norm) continue;
    const phrase = byText.get(text) ?? { text, norm, alias: matchTopic(norm), count: 0, score: 0, retrieved: 0, channels: new Set<GapChannel>() };
    const weight = CHANNEL_WEIGHT[signal.channel];
    phrase.count += n;
    phrase.score += n * weight + (signal.channel === "group_reask" ? n * weight * REASK_BONUS : 0);
    phrase.channels.add(signal.channel);
    if (signal.retrieved) phrase.retrieved += n;
    byText.set(text, phrase);
  }
  return [...byText.values()].sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
}

/** Cluster key per phrase: the vector cluster when the phrase has a vector, the alias / first-characters key otherwise. */
function clusterKeys(phrases: readonly Phrase[], vectors: BoardOptions["vectors"]): string[] {
  const keyword = (p: Phrase) => p.alias ?? `~${looseKey(p.norm)}`;
  if (!vectors) return phrases.map(keyword);
  const withVector = phrases.flatMap((p, i) => { const vector = vectors.get(p.text); return vector ? [{ i, text: p.text, weight: p.count, vector }] : []; });
  const assigned = clusterVectors(withVector, CLUSTER_THRESHOLD);
  const keys = phrases.map(keyword);
  withVector.forEach((item, j) => { keys[item.i] = `v${assigned[j]}`; });
  return keys;
}

/**
 * Cluster the signals and rank them. With `vectors` (bge-m3, keyed by the redacted phrase) phrasings that mean the same
 * thing fall into one topic even when no alias lists them; without, the keyword + alias table groups them as in #1201.
 * Score = count × channel weight, plus REASK_BONUS × weight per re-ask. A topic is a retrieval problem when most of its
 * count is marked as already held by the site, either by the signal's own `retrieved` flag or by `covers` (a vector match
 * against an essence, Q&A or knowledge entry, #1203); otherwise missing content. Ties break on count, then topic text.
 */
export function buildBoard(signals: readonly GapSignal[], options: BoardOptions = {}): GapTopic[] {
  const phrases = phrasesOf(signals);
  const keys = clusterKeys(phrases, options.vectors);
  type Grown = Cluster & { phrases: Phrase[] };
  const clusters = new Map<string, Grown>();
  const fresh = (): Grown => ({ topic: "", aliased: false, count: 0, score: 0, retrieved: 0, samples: new Map(), covers: new Map(), channels: new Set(), phrases: [] });
  phrases.forEach((phrase, i) => {
    const cluster = clusters.get(keys[i]) ?? fresh();
    cluster.count += phrase.count;
    cluster.score += phrase.score;
    cluster.phrases.push(phrase);
    cluster.samples.set(phrase.text, phrase.count);
    for (const channel of phrase.channels) cluster.channels.add(channel);
    const cover = options.covers?.get(phrase.text);
    if (cover) { cluster.covers.set(cover.source, (cluster.covers.get(cover.source) ?? 0) + phrase.count); cluster.retrieved += phrase.count; }
    else if (phrase.retrieved) cluster.retrieved += phrase.retrieved;
    clusters.set(keys[i], cluster);
  });
  for (const cluster of clusters.values()) {
    // Label: the alias most of the cluster's weight points at, else its heaviest phrasing.
    const votes = new Map<string, number>();
    for (const p of cluster.phrases) if (p.alias) votes.set(p.alias, (votes.get(p.alias) ?? 0) + p.count);
    const alias = [...votes].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
    const heaviest = [...cluster.phrases].sort((a, b) => b.count - a.count || (a.text < b.text ? -1 : 1))[0];
    cluster.aliased = alias !== undefined;
    // Vector clusters are named by their hottest phrasing: several clusters can share one alias, and the status table is
    // keyed by (week, topic), so an alias name would make "已补" on one row change its namesakes too (#1244).
    cluster.topic = options.vectors ? heaviest.text : alias ?? heaviest.text;
  }
  const ranked = [...clusters.values()]
    .filter((c) => c.aliased || c.count >= MIN_UNALIASED_COUNT)
    .sort((a, b) => b.score - a.score || b.count - a.count || (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0))
    .slice(0, TOP);
  // A topic is unique within the week: a repeat gets a numeric suffix, so (week, topic) names one row.
  const taken = new Set<string>();
  const unique = (topic: string): string => {
    let name = topic;
    for (let n = 2; taken.has(name); n++) name = `${topic}（${n}）`;
    taken.add(name);
    return name;
  };
  return ranked.map((c, i) => ({
    rank: i + 1,
    topic: unique(c.topic),
    kind: c.retrieved * 2 > c.count ? "retrieval" : "missing_content",
    count: c.count,
    score: Math.round(c.score * 10) / 10,
    samples: [...c.samples].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, MAX_SAMPLES).map(([text]) => text),
    channels: GAP_CHANNELS.filter((channel) => c.channels.has(channel)),
    coveredBy: c.retrieved * 2 > c.count ? ([...c.covers].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? "") : "",
    variants: c.phrases.length,
    clusterBy: options.vectors ? "vector" : "keyword",
  }));
}

/**
 * Before/after numbers for one set of signals, counts only: how many topics, and how many of them are a single phrasing
 * nothing else joined ("fragments"). The same signals through the keyword table and through the vectors give the
 * comparison the PR and the staging log report.
 */
export function clusterStats(signals: readonly GapSignal[], vectors?: BoardOptions["vectors"]): { phrases: number; topics: number; fragments: number } {
  const phrases = phrasesOf(signals);
  const keys = clusterKeys(phrases, vectors);
  const sizes = new Map<string, number>();
  for (const key of keys) sizes.set(key, (sizes.get(key) ?? 0) + 1);
  return { phrases: phrases.length, topics: sizes.size, fragments: [...sizes.values()].filter((n) => n === 1).length };
}

/** Dice coefficient on character bigrams of the normalized texts: 1 = same, 0 = nothing shared. */
export function similarity(a: string, b: string): number {
  const grams = (s: string) => {
    const chars = [...normalize(s).replace(/\s/g, "")];
    const out = new Map<string, number>();
    for (let i = 0; i < chars.length - 1; i++) { const g = chars[i] + chars[i + 1]; out.set(g, (out.get(g) ?? 0) + 1); }
    return out;
  };
  const x = grams(a), y = grams(b);
  let shared = 0, total = 0;
  for (const v of x.values()) total += v;
  for (const v of y.values()) total += v;
  if (total === 0) return 0;
  for (const [g, v] of x) shared += Math.min(v, y.get(g) ?? 0);
  return (2 * shared) / total;
}
