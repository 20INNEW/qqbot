/**
 * Contributor levels (#741): points for valuable contributions only, plus time in the group, mapped to four
 * levels. Pure functions; the job that gathers inputs is level-job.ts, storage is level-store.ts.
 */

export type ContributionKind = 'answer' | 'useful' | 'correction' | 'interview';
/** Points per contribution. Message counts are never an input. */
export const POINTS: Readonly<Record<ContributionKind, number>> = { answer: 10, useful: 2, correction: 5, interview: 10 };
/** One point per full month in the group, at most this many. */
export const MONTH_CAP = 12;

export const RANKS = [1, 2, 3, 4] as const;
export type Rank = (typeof RANKS)[number];
/** Shown names, lowest first. Chosen by the maintainer (#741). */
export const LEVEL_NAMES: Readonly<Record<Rank, string>> = { 1: '路过', 2: '踩坑人', 3: '填坑人', 4: '引路人' };
/** Lowest score of each rank. Rank 1 is everyone. Retuned after the backfill distribution; see the docs. */
export const DEFAULT_THRESHOLDS: readonly number[] = [0, 15, 45, 100];
/** Trust actions unlocked from this rank (#741 §2). The actions themselves are separate work. */
export const TRUSTED_RANK: Rank = 4;
export const TRUSTED_PERKS = ['把答案标「已过时」', '给夹夹的回答纠错', '推荐答案'] as const;

export interface Contribution { kind: ContributionKind; /** What earned it, e.g. an entry id. One point source per ref. */ ref: string }
export type Breakdown = Record<ContributionKind, number>;
export interface Member {
  score: number;
  /** Highest rank ever reached: levels only go up (#741 §1). */
  rank: Rank;
  months: number;
  joinedFrom: 'qq' | 'records';
  breakdown: Breakdown;
  /** Day (YYYY-MM-DD) `rank` was last raised by a run; absent for ranks set by the first backfill. */
  rankedUpOn?: string;
}
export interface LevelSnapshot { version: 1; computedAt: string; thresholds: number[]; members: Record<string, Member> }
export interface PublicLevel { rank: Rank; name: string; months: number }

export const emptyBreakdown = (): Breakdown => ({ answer: 0, useful: 0, correction: 0, interview: 0 });

/** Full calendar months from `joined` to `now`, capped. A future or bad date is 0. */
export function fullMonths(joined: string, now: string): number {
  const a = new Date(joined), b = new Date(now);
  if (!Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime()) || b < a) return 0;
  let months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
  if (b.getUTCDate() < a.getUTCDate()) months--;
  return Math.max(0, months);
}

/** Score of one person: each ref counts once, so the same answer cited twice is not double points. */
export function score(contributions: readonly Contribution[], months: number): { score: number; breakdown: Breakdown } {
  const breakdown = emptyBreakdown(), seen = new Set<string>();
  for (const c of contributions) {
    const key = `${c.kind}:${c.ref}`;
    if (seen.has(key)) continue;
    seen.add(key);
    breakdown[c.kind]++;
  }
  const points = (Object.keys(POINTS) as ContributionKind[]).reduce((sum, k) => sum + breakdown[k] * POINTS[k], 0);
  return { score: points + Math.min(MONTH_CAP, Math.max(0, months)), breakdown };
}

export function validThresholds(t: unknown): t is number[] {
  return Array.isArray(t) && t.length === RANKS.length && t[0] === 0 && t.every((n, i) => Number.isSafeInteger(n) && n >= 0 && (i === 0 || n > t[i - 1]));
}

export function rankFor(points: number, thresholds: readonly number[] = DEFAULT_THRESHOLDS): Rank {
  let rank: Rank = 1;
  for (const r of RANKS) if (points >= thresholds[r - 1]) rank = r;
  return rank;
}

/** Points still needed for the next rank, or null at the top. Measured from the current score, which may sit below a kept rank. */
export function nextStep(member: Pick<Member, 'score' | 'rank'>, thresholds: readonly number[] = DEFAULT_THRESHOLDS): { rank: Rank; name: string; need: number } | null {
  if (member.rank >= RANKS.length) return null;
  const rank = (member.rank + 1) as Rank;
  return { rank, name: LEVEL_NAMES[rank], need: Math.max(0, thresholds[rank - 1] - member.score) };
}

export interface MemberInput { contributions: readonly Contribution[]; joined?: { at: string; from: 'qq' | 'records' } }

/**
 * The next snapshot. A score can drop (withdrawn content takes its points away) but a rank never does.
 * `firstRun` (the backfill) sets ranks without marking anyone as ranked up, so launch day names nobody.
 */
export function nextSnapshot(previous: LevelSnapshot | undefined, inputs: ReadonlyMap<string, MemberInput>, now: Date, thresholds: readonly number[] = DEFAULT_THRESHOLDS, day = now.toISOString().slice(0, 10)): LevelSnapshot {
  const firstRun = !previous;
  const members: Record<string, Member> = {};
  const people = new Set([...inputs.keys(), ...Object.keys(previous?.members ?? {})]);
  for (const who of [...people].sort()) {
    const input = inputs.get(who), before = previous?.members[who];
    // Shown uncapped (「入群 27 个月」); only the score caps it.
    const months = input?.joined ? fullMonths(input.joined.at, now.toISOString()) : 0;
    const s = score(input?.contributions ?? [], months);
    const computed = rankFor(s.score, thresholds);
    const rank = Math.max(computed, before?.rank ?? 1) as Rank;
    const raised = !firstRun && rank > (before?.rank ?? 1);
    const rankedUpOn = raised ? day : before?.rankedUpOn;
    members[who] = { score: s.score, rank, months, joinedFrom: input?.joined?.from ?? before?.joinedFrom ?? 'records', breakdown: s.breakdown, ...(rankedUpOn ? { rankedUpOn } : {}) };
  }
  return { version: 1, computedAt: now.toISOString(), thresholds: [...thresholds], members };
}

export const publicLevel = (m: Pick<Member, 'rank' | 'months'>): PublicLevel => ({ rank: m.rank, name: LEVEL_NAMES[m.rank], months: m.months });

/** Who reached a new rank on a day within [from, to], highest rank first. */
export function levelUpsIn(snapshot: LevelSnapshot | undefined, from: string, to: string): { who: string; rank: Rank }[] {
  if (!snapshot) return [];
  return Object.entries(snapshot.members)
    .filter(([, m]) => m.rankedUpOn && m.rankedUpOn >= from && m.rankedUpOn <= to)
    .map(([who, m]) => ({ who, rank: m.rank }))
    .sort((a, b) => b.rank - a.rank || a.who.localeCompare(b.who, 'zh'));
}

export function validSnapshot(v: unknown): v is LevelSnapshot {
  const s = v as LevelSnapshot;
  return !!s && s.version === 1 && typeof s.computedAt === 'string' && validThresholds(s.thresholds) && !!s.members && typeof s.members === 'object' && !Array.isArray(s.members)
    && Object.values(s.members).every(m => !!m && RANKS.includes(m.rank) && Number.isSafeInteger(m.score) && Number.isSafeInteger(m.months));
}

/** How many people sit at each rank: the backfill report. */
export function distribution(snapshot: LevelSnapshot): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(RANKS.map(r => [`${r} ${LEVEL_NAMES[r]}`, 0]));
  for (const m of Object.values(snapshot.members)) out[`${m.rank} ${LEVEL_NAMES[m.rank]}`]++;
  return out;
}
