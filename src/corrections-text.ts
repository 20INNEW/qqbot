/**
 * The admin's corrections as the prompt shows them. No imports: the bot (src/corrections.ts) and the cloud group
 * Worker (src/group-agent/group-settings.ts) render the same list the same way.
 */

/**
 * Pending behaviour rules (#1156): at the cap a new rule is refused, nothing is evicted. The maintainer consolidates
 * them into src/persona.ts (scripts/corrections-worksheet.ts). 20 is a proposal for the maintainer to confirm.
 */
export const MAX_PENDING_RULES = 60;
export const CORRECTION_CHARS = 300;

/** The fixed refusal at the cap, for both save_correction tools. */
export const PENDING_RULES_FULL = `（待整理的行为规则已满 ${MAX_PENDING_RULES} 条，这条没有记下，也没有挤掉旧的。请先找维护者整理：稳定的规则合进人设，重复的删掉，之后再记新的。事实类的修正可以收录进本群学习库。未执行任何权限或开关变更）`;

export interface Correction {
  t: string;
  text: string;
  /** Bot file only: the entry has been seen in D1, so its absence there means it was deleted (#876). */
  synced?: true;
}

// Only explicit, target-specific manual list state is obsolete authority.
// Do not classify topic policies or factual explanations by isolated keywords.
export function isHistoricalManualReplyState(text: string): boolean {
  return /^(?:管理员指定)?拉黑(?:群成员\s*)?QQ\s*\d+[，,。]|^解除对\s*QQ\s*\d+\s*的拉黑[，,。]/i.test(text.trim());
}

// This is a memory-write guard, not authorization: execution still requires the
// deterministic owner/global command gate in manual-reply-control.
export function isCorrectionManagementRequest(text: string): boolean {
  const value = text.trim();
  return isHistoricalManualReplyState(value)
    || /^(?:请)?(?:拉黑|解除|解封|封禁)\s*(?:对\s*)?(?:群成员\s*)?QQ\s*\d+(?:\s*(?:的)?(?:拉黑|限制|黑名单))?[。！!]?$/i.test(value)
    || /^\/reply-blocklist\s+global\s+(?:block|unblock)\s+\d+$/i.test(value)
    || /^(?:请)?(?:开启|关闭|解除)(?:群)?娱乐(?:模式|限制)[。！!]?$/u.test(value);
}

export function correctionsText(list: readonly Correction[]): string {
  return list.filter(c => !isHistoricalManualReplyState(c.text)).map((c, i) => `${i + 1}. （${c.t.slice(0, 10)}）${c.text}`).join("\n");
}

/** The row id in D1 group_corrections: the same entry has the same id on both sides. */
export async function correctionId(c: Pick<Correction, "t" | "text">): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${c.t}\n${c.text}`));
  return [...new Uint8Array(digest)].slice(0, 16).map(b => b.toString(16).padStart(2, "0")).join("");
}
