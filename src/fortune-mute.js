/**
 * 算命禁言（groupPolicies.<群号>.fortuneMute）的判断和执行，不依赖 Node。bot（src/group-moderation.ts）和路由 DO（#334）共用。
 * 只认直接、完整的请求；禁言只给普通成员，夹夹自己必须是管理员或群主；提示语从不声称禁言成功。
 * 「每条消息最多一次、结果不明不重试」由调用方保证：bot 先落盘 intent，路由 DO 先写去重记录。
 */

/** Anchored request grammar: no free-text tail, quoted context or third-party target. */
export function directFortuneRequest(text) {
  const t = text.trim().replace(/[！!？?。～~]+$/u, '').trim();
  const prefix = '(?:(?:请|麻烦)(?:你)?\\s*)?(?:(?:你能|你可以|能不能|可不可以|能|可以)\\s*)?';
  const action = '(?:算命|算个命|算一下命|算一算命|占卜|占卜一下|算卦|算一卦|算个卦|算一下卦|抽个塔罗牌|抽一张塔罗牌|用塔罗占卜一下)';
  const topic = '(?:(?:今年|明年|最近|本月|下个月)的)?(?:运势|姻缘|事业|财运|感情|学业)';
  const birthday = '(?:我的生日是|我出生于)[12][0-9]{3}年(?:[1-9]|1[0-2])月(?:[1-9]|[12][0-9]|3[01])日';
  const ending = '(?:\\s*(?:吧|吗|么|好吗|可以吗))?';
  // Bare imperatives remain supported, but added topics/data require explicit 我.
  const bare = new RegExp(`^${prefix}${action}${ending}$`, 'u');
  const personal = new RegExp(`^${prefix}(?:帮我|给我|为我)\\s*(?:${action}|(?:算一下|算算|算一算)${topic})(?:[，,]\\s*(?:${birthday}|(?:看看|算算)(?:我的)?${topic}))?${ending}$`, 'u');
  return bare.test(t) || personal.test(t);
}

const positive = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const ack = (r) => r?.status === 'ok' && r.retcode === 0;
export const FORTUNE_NOTICE = '本群不受理算命、占卜、算卦请求。';

/**
 * Structure of a direct request addressed to the bot. Group config is the caller's check.
 * Returns undefined when not a candidate, otherwise { replyId } (the quoted message to verify, or null for an @).
 */
export function fortuneCandidate(ev, selfId) {
  if (ev?.post_type !== 'message' || ev.message_type !== 'group' || !positive(ev.group_id) ||
    !positive(ev.user_id) || !positive(selfId) || ev.self_id !== selfId ||
    (ev.sender?.user_id != null && ev.sender.user_id !== ev.user_id) ||
    !Number.isSafeInteger(ev.message_id) || ev.message_id === 0 || !Array.isArray(ev.message)) return undefined;
  const segments = ev.message;
  if (segments.some((s) => !['text', 'at', 'reply'].includes(s?.type))) return undefined;
  const ats = segments.filter((s) => s.type === 'at');
  if (ats.some((s) => String(s.data?.qq) !== String(selfId))) return undefined;
  const replies = segments.filter((s) => s.type === 'reply');
  if (replies.length > 1) return undefined;
  const text = segments.filter((s) => s.type === 'text').map((s) => s.data?.text ?? '').join('');
  if (!directFortuneRequest(text)) return undefined;
  if (replies.length) {
    // A reply to somebody else is ambiguous even if it also contains an @bot.
    const id = String(replies[0].data?.id ?? '');
    return /^-?\d+$/.test(id) ? { replyId: id } : undefined;
  }
  return ats.length ? { replyId: null } : undefined;
}

/** A quoted request counts only when the quoted message is the bot's own, in the same group. Throws when unverifiable. */
export async function quotesBot(ev, selfId, replyId, call) {
  const r = await call('get_msg', { message_id: replyId });
  return ack(r) && String(r.data?.message_id) === replyId && r.data?.group_id === ev.group_id &&
    (r.data?.user_id ?? r.data?.sender?.user_id) === selfId;
}

/**
 * Fresh member roles, then at most one 24h ban. beforeBan runs right before the only irreversible action
 * (the bot writes its durable intent there; a throw skips the ban). Returns the final state; never retried.
 */
export async function muteFortuneTeller(ev, selfId, { protectedUser = false, call, beforeBan = () => {} }) {
  let state = 'permission-unavailable';
  try {
    if (ev.user_id === selfId || protectedUser) state = 'protected';
    else {
      const member = async (user) => {
        const r = await call('get_group_member_info', { group_id: ev.group_id, user_id: user, no_cache: true });
        if (!ack(r) || r.data?.group_id !== ev.group_id || r.data?.user_id !== user) throw new Error('unverified member');
        return r.data.role;
      };
      const botRole = await member(selfId);
      const targetRole = await member(ev.user_id);
      if (targetRole === 'admin' || targetRole === 'owner') state = 'protected';
      else if (!['admin', 'owner'].includes(botRole) || targetRole !== 'member') state = 'permission-denied';
      else {
        await beforeBan();
        state = 'unknown';
        const result = await call('set_group_ban', { group_id: ev.group_id, user_id: ev.user_id, duration: 86400 });
        state = ack(result) ? 'sent' : 'rejected';
      }
    }
  } catch { /* A thrown transport error after intent may mean a lost ACK. */ }
  return state;
}

/** A neutral rule notice never claims a punishment succeeded. Returns 'ok', 'failed' or 'unknown'. */
export async function fortuneNotice(groupId, call) {
  try {
    const notice = await call('send_group_msg', { group_id: groupId, message: [{ type: 'text', data: { text: FORTUNE_NOTICE } }] });
    return ack(notice) ? 'ok' : 'failed';
  } catch { return 'unknown'; }
}
