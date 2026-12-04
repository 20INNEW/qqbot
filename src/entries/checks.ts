import { publicRisk } from '../dashboard/public-sanitizer.js';
import { desensitizeText } from '../dashboard/desensitize.js';
import type { EntryInput } from './entry-rules.js';

/**
 * Automatic checks shown beside an entry in admin review (#228). Hints for the reviewer, not a
 * gate: publishing is still decided by the admin, and visitors are still protected by the read-time
 * rules in public.ts (every source public, no risky text).
 *
 * - privacy: the publication sanitizer (contacts, secrets, "请勿公开", private paths) plus the
 *   dashboard digit heuristic (phone and QQ-like numbers) on every text field;
 * - sources: whether every source is in the current public projection;
 * - asker: second-person phrases that speak to the original asker ("你可以", "你的", "楼主", "@"),
 *   which read oddly in an entry written for everyone. A plain regex: it flags, the admin decides;
 * - timeliness: information older than `STALE_MONTHS`, or marked "可能过期".
 */
export type CheckKind = 'privacy' | 'sources' | 'asker' | 'timeliness';
export interface EntryCheck { kind: CheckKind; ok: boolean; note: string }
export const STALE_MONTHS = 6;

type Checked = Pick<EntryInput, 'title' | 'conclusion' | 'points' | 'discussion' | 'asOf' | 'mayExpire' | 'sourceIds'>;
const RISK_LABEL: Record<string, string> = { credential: '疑似密钥', contact: '联系方式', private_data: '“请勿公开”或内部路径' };
const ASKER = /你(?:可以|的|要|需要|应该|先|也可以|这个|问的|说的)|楼主|题主|@/;

function fields(e: Checked): [string, string][] {
  const out: [string, string][] = [['标题', e.title], ['结论', e.conclusion], ...e.points.map((p, i): [string, string] => [`要点 ${i + 1}`, p])];
  if (e.discussion) {
    e.discussion.sides.forEach((s, i) => out.push([`观点 ${i + 1}`, [s.label, ...s.reasons].join('\n')]));
    if (e.discussion.consensus) out.push(['共识', e.discussion.consensus]);
  }
  return out;
}

function monthsBefore(day: string, months: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

export function entryChecks(e: Checked, publicSourceIds: ReadonlySet<string>, now = new Date()): EntryCheck[] {
  const texts = fields(e);
  const privacy: string[] = [];
  for (const [where, text] of texts) {
    const risk = text.trim() ? publicRisk(text) : null;
    if (risk && RISK_LABEL[risk]) privacy.push(`${where}含${RISK_LABEL[risk]}`);
    else if (desensitizeText(text) !== text) privacy.push(`${where}含疑似号码或长数字`);
  }
  const missing = e.sourceIds.filter(id => !publicSourceIds.has(id)).length;
  const asker = texts.flatMap(([where, text]) => { const m = ASKER.exec(text); return m ? [`${where}有“${m[0]}”`] : []; });
  const stale = e.asOf < monthsBefore(now.toISOString().slice(0, 10), STALE_MONTHS);
  return [
    { kind: 'privacy', ok: !privacy.length, note: privacy.length ? privacy.join('；') : '没有发现联系方式、密钥或“请勿公开”' },
    { kind: 'sources', ok: !missing, note: missing ? `还有 ${missing} 个来源没有公开，发布会被拒绝` : `${e.sourceIds.length} 个来源都已公开` },
    { kind: 'asker', ok: !asker.length, note: asker.length ? `${asker.join('；')}，像是在对提问人说话` : '没有对提问人说的话' },
    { kind: 'timeliness', ok: !stale && !e.mayExpire, note: stale ? `信息截至 ${e.asOf}，已超过 ${STALE_MONTHS} 个月` : e.mayExpire ? `标了“可能过期”，信息截至 ${e.asOf}` : `信息截至 ${e.asOf}` },
  ];
}
