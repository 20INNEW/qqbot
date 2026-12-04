/**
 * Explicit interview submissions and queries. Plain JS with no imports: the bot
 * (src/group-intents.ts), the group Worker and the connector's routing object (#923) share this one copy.
 */

/** @param {string} text */
export const interviewIntent = (text) => /^(?:把这段面经投稿到公开面经栏目|投稿公开面经|查询我的面经|撤回我的面经|管理员隐藏面经|管理员查询面经|管理员查看面经|管理员公开面经)/u.test(String(text).trim());
