/** Conservative application budget in Unicode code points, not a QQ platform limit.
 * URLs and fenced code are atomic and may exceed it; delivery errors are surfaced.
 */
// Presentation is selected by callers; the transport only honors opts.forward.
export const DEFAULT_FORWARD_THRESHOLD = 200;
export const REPLY_BUDGET = 1800;
export const REPLY_INTERVAL_MS = 500;
export type DeliveryAck = { messageId: string; messageIndex: number; totalMessages: number; forward: boolean; nodeCount: number };
export type ReplyOptions = { privateDocument?: boolean; forward?: boolean; onDeliveryAck?: (ack: DeliveryAck) => void; onLateDeliveryAck?: (ack: DeliveryAck) => void; onAck?: (messageId: unknown) => void; current?: () => boolean };
export type ReplySender = (segments: any[], options?: ReplyOptions) => void | Promise<void>;

export function explicitForward(text: string): boolean | undefined {
  // Only direct request clauses. Quoted examples, code and reported speech are inert.
  const direct = text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`]*`|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/g, '').replace(/^[ \t]*>.*$/gm, '');
  const clauses = direct.split(/[。！？!?\n；;，,]/).map(clause => clause.trim());
  if (clauses.some(clause => /^(?:但|但是)?(?:请|麻烦)?(?:这次|本轮)?(?:的?(?:回答|回复))?(?:不要|别|不用|不需要|禁止|取消)(?:用|使用)?合并(?:转发)?(?:回复|回答)?(?:我)?$/.test(clause))) return false;
  return clauses.some(clause => /^(?:请|麻烦|帮我)?(?:合并转发(?:给我)?|用合并转发(?:回复|回答)(?:我)?|把(?:这次的?|本轮的?)?(?:回答|回复)合并转发给我)[，,\s]*$/.test(clause.trim())) ? true : undefined;
}

/** The line under a backup model's answer. Shown in QQ only; memory keeps the answer without it. */
export const fallbackFootnote = (name: string): string => `（本次由备用 ${name} 回答）`;

/** Unicode code points (not UTF-16 units or graphemes); this is an app default, not a QQ limit. */
export function shouldForward(answer: string, preference: boolean | undefined, config?: { enabled?: boolean; threshold?: unknown }): boolean {
  if (preference !== undefined) return preference;
  const threshold = typeof config?.threshold === 'number' && Number.isSafeInteger(config.threshold) && config.threshold > 0
    ? config.threshold : DEFAULT_FORWARD_THRESHOLD;
  return config?.enabled !== false && Array.from(answer).length > threshold;
}

export function splitPlainReply(text: string, budget = REPLY_BUDGET): string[] {
  if (!Number.isSafeInteger(budget) || budget < 1) throw new Error('Invalid reply budget');
  const units: { text: string; atomic: boolean }[] = [];
  let fence = '', code = '';
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (fence) {
      code += line;
      const closing = line.trim();
      if (closing.length >= fence.length && [...closing].every(c => c === fence[0])) {
        units.push({ text: code, atomic: true }); fence = ''; code = '';
      }
    } else {
      const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (opening) { fence = opening[1]!; code = line; }
      else units.push({ text: line, atomic: false });
    }
  }
  if (code) units.push({ text: code, atomic: true });
  const chunks: string[] = []; let chunk = '';
  const size = (s: string) => Array.from(s).length;
  const flush = () => { if (chunk) chunks.push(chunk); chunk = ''; };
  const add = (s: string) => { if (chunk && size(chunk) + size(s) > budget) flush(); chunk += s; };
  for (const { text: unit, atomic } of units) {
    if (size(unit) <= budget || atomic) { add(unit); continue; }
    // Preserve URLs even when embedded in a long line; split other text by grapheme.
    for (const token of unit.split(/(https?:\/\/[^\s<>]+|`[^`]*`)/g)) {
      if (/^(?:https?:\/\/|`)/.test(token)) { add(token); continue; }
      for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(token)) add(segment);
    }
  }
  flush(); return chunks;
}
