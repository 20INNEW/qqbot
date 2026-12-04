/**
 * Topic clusters for /api/stats (#704). No Node imports: the origin (src/dashboard/store.ts) and the group
 * Worker's daily rollup (src/sessions/daily-stats-core.ts, #887) both call these. The overlap rule lives
 * only here.
 */
import { tokenize } from "../corpus-tokens.js";

/** How many clusters one day may grow while it is being built. The stored row keeps fewer (DAY_TOPICS). */
export const STATS_MAX_CLUSTERS = 400;

export interface TopicCluster {
  tokens: Set<string>;
  count: number;
  sample: string;
}

/** 一条文本归入已有簇（词重叠 ≥ 0.5）或另起一簇；新簇数封顶 STATS_MAX_CLUSTERS。聚类口径只在这里。 */
export function placeInClusters(clusters: TopicCluster[], tokens: Set<string>, sample: string): void {
  let best: TopicCluster | null = null;
  let bestOverlap = 0;
  for (const c of clusters) {
    let overlap = 0;
    const smaller = Math.min(tokens.size, c.tokens.size);
    for (const t of tokens) if (c.tokens.has(t)) overlap++;
    const ratio = overlap / Math.max(1, smaller);
    if (ratio > bestOverlap) {
      bestOverlap = ratio;
      best = c;
    }
  }
  if (best && bestOverlap >= 0.5) {
    best.count++;
    for (const t of tokens) best.tokens.add(t);
  } else if (clusters.length < STATS_MAX_CLUSTERS) {
    clusters.push({ tokens, count: 1, sample });
  }
}

/** 话题候选文本的分词；不够格（太短、纯占位）返回 null。 */
export function topicTokens(text: string): { tokens: Set<string>; sample: string } | null {
  const t = text.trim();
  if (t.length < 6) return null;
  if (/^\[[^\]]+\]$/.test(t)) return null; // "[发送了一张图片]" 之类的占位文本不算话题
  const tokens = new Set(tokenize(t));
  return tokens.size === 0 ? null : { tokens, sample: t.slice(0, 80) };
}

/** 只聚类，不筛次数：#704 按天预聚合时把每天的簇存下来，跨天再合并。 */
export function clusterDay(msgs: Array<{ text: string }>): TopicCluster[] {
  const clusters: TopicCluster[] = [];
  for (const m of msgs) {
    const c = topicTokens(m.text);
    if (c) placeInClusters(clusters, c.tokens, c.sample);
  }
  return clusters;
}
