import { LEVEL_NAMES, MONTH_CAP, POINTS, TRUSTED_PERKS, TRUSTED_RANK, nextStep, type Member } from './levels.js';

/**
 * The workspace's own level card (#741): rank, score, each kind of contribution and what the next level needs.
 * Shown only to its owner. Shared by the origin (level-routes.ts) and the Worker (#858), so no Node or config imports.
 */
const LABELS = { answer: '回答被整理进答案', useful: '内容被点「有用」', correction: '纠正夹夹并被采纳', interview: '面经投稿被公开' } as const;

export function myLevel(member: Pick<Member, 'score' | 'rank' | 'months' | 'breakdown'> | undefined, thresholds: readonly number[]) {
  if (!member) return null;
  const items: { label: string; count: number; points: number }[] = (Object.keys(LABELS) as (keyof typeof LABELS)[]).map(kind => ({ label: LABELS[kind], count: member.breakdown[kind], points: member.breakdown[kind] * POINTS[kind] }));
  items.push({ label: `入群时间（每月 1 分，最多 ${MONTH_CAP} 分）`, count: member.months, points: Math.min(MONTH_CAP, member.months) });
  return {
    rank: member.rank, name: LEVEL_NAMES[member.rank], months: member.months, score: member.score, items,
    next: nextStep(member, thresholds),
    perks: member.rank >= TRUSTED_RANK ? [...TRUSTED_PERKS] : [],
  };
}
