/** Only trusted host error codes select QQ notices. Never interpolate exceptions,
 * model text, paths, credentials or tool output into these messages. */
const notices = {
  quota: '主模型额度暂不可用，现在无法继续回答，请稍后再试。',
  authentication: '主模型凭据不可用，请管理员检查登录状态。',
  service: '回答服务暂时连接不上，请稍后再试。',
  incomplete: '这次没能完成回答，请稍后再试。',
  quota_state: '回答服务暂不可用，请管理员检查服务状态。',
  reference_unreadable: '这条引用我没读全，请直接发送原文或重新转发。',
  attachment_unreadable: '这个附件没读取成功，请重新发送附件。',
  image_unreadable: '这张图片没读取成功，请重新发送图片。',
  image_unsupported: '当前可用的回答服务无法读取图片，请稍后再试。',
  context_too_large: '这次资料太多，当前可用的回答服务无法完整处理，请分成几次发送。',
  presentation_link: '回答未发送：有一个链接超过合并消息的长度限制，请改为要求普通消息回答。',
  presentation_unavailable: '回答还没发出，消息排版暂时失败，请稍后再试。',
  send_uncertain: '刚才回复是否送达还没确认，我先不重复发送，请检查聊天记录。',
  deadline: '这次回答等待太久，已停止，请稍后再试。',
} as const;
export type UserNoticeCode = keyof typeof notices;
export const userNotice = (code: UserNoticeCode): string => notices[code];
export function modelNoticeCode(failure?: string): UserNoticeCode {
  return failure === 'quota' ? 'quota' : failure === 'authentication' ? 'authentication'
    : ['rate_limit','overload','service','no_progress','circuit_open'].includes(failure ?? '') ? 'service' : 'incomplete';
}
/** Host fallbacks written by respond() when the model gave nothing usable (also the group Durable Object, #918). */
export const HOST_FALLBACKS = ['这个问题我想太久了，换个问法试试？', '模型上游这会儿抽风了（可能限流），稍后再问我一次 🙏', '我这边出了点小问题，过会儿再试 🤖'] as const;
/** The protected queue's own notices (handler.ts and the group Durable Object, #885). */
export function queueNotice(code: 'full' | 'user_waiting' | 'expired', waitMs = 0): string {
  return code === 'full' ? '本群等待队列已满，本条未受理，请稍后再问。'
    : code === 'user_waiting' ? '你已有一条问题在等待，本条未受理。'
    : `本条排队已超过${waitMs / 1000}秒，未执行，请稍后重新提问。`;
}
/** 'write': a tool that changes state ran. 'unknown': a tool ran whose effects are not reviewed;
 * nothing is claimed about an operation result, only that it was not safe to redo automatically. */
export function uncertainOperationNotice(failure?: string, effect: 'write' | 'unknown' = 'write'): string {
  const prefix = failure === 'quota' ? '主模型额度暂不可用。'
    : failure === 'authentication' ? '主模型凭据不可用。' : '回答服务暂不可用。';
  return prefix + (effect === 'write' ? '刚才操作的结果还没确认，我先不重复执行，请先核对操作结果。' : '刚才已调用的工具无法确认能否安全重做，所以没有自动改用备用模型，请稍后重新提问。');
}
