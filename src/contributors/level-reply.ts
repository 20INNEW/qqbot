/**
 * The contributor_level reply (#741), shared by the bot (src/tools/contributor-level.ts, local snapshot) and the
 * group Worker (src/group-agent/host-tools.ts, the D1 copy). No Node imports.
 */
import { LEVEL_NAMES, nextStep, type Member } from './levels.js';

export const NO_LEVEL = '还没有你的等级记录。等级按被整理进答案的回答、公开的面经和入群时间计算，每六小时更新一次。';

/** The asker's own level line. `member` is the asker's row of the snapshot, never anyone else's. */
export function levelText(member: Pick<Member, 'score' | 'rank' | 'months'> | undefined, thresholds: readonly number[]): string {
  if (!member) return NO_LEVEL;
  const next = nextStep(member, thresholds);
  return `你现在是「${LEVEL_NAMES[member.rank]}」（第 ${member.rank} 级），${member.score} 分，入群 ${member.months} 个月。`
    + (next ? `离「${next.name}」还差 ${next.need} 分。` : '已经是最高一级。')
    + '分数明细在网站工作台。';
}
