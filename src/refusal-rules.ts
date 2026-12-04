/**
 * The refusal texts and command grammar, without imports: the bot (turn-outcome.ts, manual-reply-control.ts,
 * group-refusal-control.ts) and the cloud group Worker (src/group-agent/refusals.ts, #878) use the same copy.
 */

/** A final model answer that counts toward the group's three refusals. */
export const isFinalRefusal = (text: string) => /^(?:回复\s+[^\r\n：:]+[：:]\s*)?不予回答\s*[。.!！?？…，,；;、]*\s*$/u.test(text.trim());

export const MANUAL_REPLY_HELP = '仅全局管理员可直接发送纯文本：/reply-blocklist global status QQ号、/reply-blocklist global block QQ号、/reply-blocklist global unblock QQ号。global 表示所有群和私信的手动拒答名单；不等于本群三拒、QQ禁言或踢人。';
export const MANUAL_REPLY_UNCONFIRMED = '未确认操作成功；请查询状态。存储异常时保持保护。';
export const REFUSAL_USAGE = '用法：/refusal status QQ号 或 /refusal reset QQ号（仅本群）';
export const REFUSAL_RESET = '已解除本群限制并清零计数。';
export const REFUSAL_UNAVAILABLE = '状态不可用，本群保持保护；需维护人员检查持久存储。';

export function parseManualReplyCommand(text: string): { action: 'status' | 'block' | 'unblock'; userId: number } | undefined {
  const m = /^\/reply-blocklist global (status|block|unblock) ([1-9]\d*)$/.exec(text.trim());
  if (!m || !Number.isSafeInteger(Number(m[2]))) return undefined;
  return { action: m[1] as 'status' | 'block' | 'unblock', userId: Number(m[2]) };
}

export function parseRefusalCommand(text: string): { action: 'status' | 'reset'; userId: number } | undefined {
  const m = /^\/refusal (status|reset) ([1-9]\d*)$/.exec(text.trim());
  if (!m || !Number.isSafeInteger(Number(m[2]))) return undefined;
  return { action: m[1] as 'status' | 'reset', userId: Number(m[2]) };
}

export const refusalStatusText = (r: { confirmedCount: number; uncertainAttempts: number; blocked: boolean }) =>
  `本群 confirmedCount：${r.confirmedCount}/3；uncertainAttempts：${r.uncertainAttempts}；blocked：${r.blocked}。`;

/** The receipt of a global list command, after the change was read back. */
export function manualReplyReceipt(result: { changed: boolean; blocked: boolean }, layer: string): string {
  const manual = result.changed ? (result.blocked ? '已加入全局手动拒答名单' : '已移出全局手动拒答名单') : (result.blocked ? '已在全局手动拒答名单中' : '已不在全局手动拒答名单中');
  return `${manual}，已回读并核对实时拦截状态。${layer}其他准入规则仍适用；未改变QQ禁言、踢人或娱乐开关。`;
}

export const refusalLayerText = (refusalGroup: boolean, groupLimited: boolean) =>
  !refusalGroup ? '本群不启用三拒限制。' : groupLimited ? '本群仍受三拒限制或存储保护；本操作未解除该层。' : '本群当前无三拒限制。';
