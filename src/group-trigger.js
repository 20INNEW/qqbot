/**
 * The group mention check processOne already uses, shared with the connector
 * so the Durable Object path cannot grow a second copy.
 */

/** @param {unknown} message @param {number} selfId */
export function mentionsBot(message, selfId) {
  const id = Number(selfId);
  return id > 0 && Array.isArray(message) && message.some((part) => part && part.type === "at" && Number(part.data?.qq) === id);
}

/** Text the bot would ask, after the same leading @name strip as processOne. */
export function groupQuestionText(message) {
  return (Array.isArray(message) ? message : [])
    .filter((part) => part && part.type === "text")
    .map((part) => part.data?.text ?? "")
    .join("")
    .trim()
    .replace(/^@\S+\s*/, "")
    .trim();
}

export function questionTooLong(question, max) {
  return typeof max === "number" && question.length > max;
}

/** Same group-manager rule as canManageGroup. Admins are not rate limited. */
export function managesGroup(userId, groupId, policy = {}) {
  if (!Number.isSafeInteger(userId) || userId <= 0) return false;
  if (!Number.isSafeInteger(groupId) || groupId <= 0) return false;
  if (!(policy.groups ?? []).includes(groupId)) return false;
  if ((policy.admins ?? []).includes(userId)) return true;
  return policy.groupAdmins?.[String(groupId)]?.includes(userId) === true;
}

export const GROUP_REPLIES = Object.freeze({
  emptyPing: "在的，有什么想问的？",
  tooLong: "问题有点长，能精简一下吗 🙏",
  globalLimited: "今天问题有点多，我先歇会儿 😴",
});

/**
 * Whether this group message may call the model. rateCheck must be the existing
 * limiter (peek or checkRate) and must not be a second quota. selected is the
 * group file's model; a missing provider means the file is unusable and the
 * unset default must not be invented here.
 */
export function admitGroupMessage(event, opts) {
  if (!event || event.post_type !== "message" || event.message_type !== "group") return { kind: "ignore" };
  if (opts.inScope === false) return { kind: "ignore" };
  if (!mentionsBot(event.message, opts.selfId)) return { kind: "ignore" };
  const question = groupQuestionText(event.message);
  const parts = Array.isArray(event.message) ? event.message : [];
  const hasImage = parts.some((part) => part?.type === "image");
  const hasCarrier = parts.some((part) => part && ["reply", "forward", "json", "node"].includes(part.type));
  const hasFile = parts.some((part) => part && ["file", "onlinefile", "flashtransfer"].includes(part.type));
  let asked = question;
  if (!asked && hasImage) asked = "请解读我发送的图片";
  else if (!asked && hasCarrier) asked = "请解读我引用或转发的消息";
  if (!asked) return hasFile ? { kind: "silent" } : { kind: "reply", text: GROUP_REPLIES.emptyPing };
  if (questionTooLong(question, opts.limits?.maxQuestionLen)) return { kind: "reply", text: GROUP_REPLIES.tooLong };
  const rate = opts.rateCheck(Number(event.user_id), opts.isAdmin === true, `group:${event.group_id}`, opts.now ?? Date.now());
  if (!rate.ok) {
    if (rate.reason === "global_rate_limited") return { kind: "reply", text: GROUP_REPLIES.globalLimited, reason: rate.reason };
    return { kind: "silent", reason: rate.reason ?? "user_rate_limited" };
  }
  if (!opts.selected?.provider || !opts.selected?.id) return { kind: "silent", reason: "model" };
  return { kind: "model", question: asked, selected: { provider: opts.selected.provider, id: opts.selected.id } };
}
