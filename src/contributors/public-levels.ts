import type { Conversation, PublicMessage } from '../dashboard/projection-core.js';
import { levelUpsIn, publicLevel, LEVEL_NAMES, type LevelSnapshot, type PublicLevel, type Rank } from './levels.js';

/**
 * Levels in public responses (#741). Keyed by internal pseudonym; people who hid their level are left out,
 * so a hidden level is absent from every response, not merely not drawn.
 */
export type LevelMap = ReadonlyMap<string, PublicLevel>;
export const NO_LEVELS: LevelMap = new Map();

export function levelMap(snapshot: LevelSnapshot | undefined, hidden: ReadonlySet<string>): LevelMap {
  if (!snapshot) return NO_LEVELS;
  const out = new Map<string, PublicLevel>();
  for (const [who, m] of Object.entries(snapshot.members)) if (!hidden.has(who)) out.set(who, publicLevel(m));
  return out;
}

// A hide or show bumps this, so every loader in the process re-reads on its next call.
let generation = 0;
export const invalidateLevels = () => { generation++; };

/**
 * The snapshot is cheap (mtime cache); the hidden list is an account query, cached for `ttlMs` and re-read at once
 * after a change in this process. A failed hidden-list read shows no levels at all: hiding must never fail open.
 */
export function levelLoader(snapshot: () => LevelSnapshot | undefined, hiddenPseudonyms: () => Promise<Set<string>>, ttlMs = 5_000, now = () => Date.now()) {
  let cache: { at: number; gen: number; hidden: Set<string> } | null = null;
  return async (): Promise<LevelMap> => {
    const s = snapshot();
    if (!s) return NO_LEVELS;
    if (!cache || cache.gen !== generation || now() - cache.at >= ttlMs) {
      const gen = generation;
      try { cache = { at: now(), gen, hidden: await hiddenPseudonyms() }; }
      catch (e: any) {
        console.error('[levels] 关闭显示的名单读取失败，本次不显示等级:', e?.code ?? e?.name ?? 'error');
        return NO_LEVELS;
      }
    }
    return levelMap(s, cache.hidden);
  };
}

/** A stored message with its speaker's level attached, before it is presented (the spread in presentMessage keeps it). */
export function withLevel<M extends PublicMessage>(m: M, levels: LevelMap): M & { level?: PublicLevel } {
  const level = m.role === 'user' ? levels.get(m.speaker) : undefined;
  return level ? { ...m, level } : m;
}

export function conversationWithLevels(c: Conversation, levels: LevelMap): Conversation {
  if (!levels.size) return c;
  return c.kind === 'qa'
    ? { ...c, question: withLevel(c.question, levels), answer: withLevel(c.answer, levels), ...(c.context ? { context: c.context.map(m => withLevel(m, levels)) } : {}) }
    : { ...c, message: withLevel(c.message, levels) };
}

export interface LevelUps { named: { name: string; profile: string; rank: Rank; level: string }[]; others: number }

/**
 * 周报「本周升级的人」: names only people who turned attribution on (and did not hide their level); the rest are a count.
 * `named` maps an internal pseudonym to the chosen name of someone shown by name.
 */
export function weeklyLevelUps(snapshot: LevelSnapshot | undefined, report: { from: string; to: string }, named: ReadonlyMap<string, { name: string }>, hidden: ReadonlySet<string>): LevelUps {
  const out: LevelUps = { named: [], others: 0 };
  for (const up of levelUpsIn(snapshot, report.from, report.to)) {
    const a = named.get(up.who);
    if (a && !hidden.has(up.who)) out.named.push({ name: a.name, profile: a.name, rank: up.rank, level: LEVEL_NAMES[up.rank] });
    else out.others++;
  }
  return out;
}

/** One line for the group post, or '' when nobody ranked up. */
export function levelUpsLine(ups: LevelUps): string {
  if (!ups.named.length && !ups.others) return '';
  const names = ups.named.map(u => `${u.name}（${u.level}）`).join('、');
  if (!names) return `本周升级：${ups.others} 位群友升了一级。`;
  return `本周升级：${names}${ups.others ? `，另有 ${ups.others} 位群友` : ''}。`;
}
