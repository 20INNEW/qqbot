// Fields the host adds when it forwards a group message.
import { managesGroup } from "../../src/group-trigger.js";

export function annotateGroupEvent(event, { groups, admins, groupAdmins, rateLimit, groupPolicies } = {}) {
  if (!event || event.post_type !== "message" || event.message_type !== "group") return {};
  const groupId = Number(event.group_id);
  const userId = Number(event.user_id);
  const annotated = {
    inScope: Array.isArray(groups) ? groups.includes(groupId) : true,
    admin: managesGroup(userId, groupId, { groups: groups ?? [], admins: admins ?? [], groupAdmins: groupAdmins ?? {} }),
    // #334: same rule as the bot's repeatEnabled (src/group-moderation.ts): configured group, not switched off.
    antiRepeat: Array.isArray(groups) && groups.includes(groupId) && groupPolicies?.[String(groupId)]?.antiRepeat !== false,
    // #334: the bot's fortuneMute switch (src/group-moderation.ts): configured group, explicitly on.
    fortuneMute: Array.isArray(groups) && groups.includes(groupId) && groupPolicies?.[String(groupId)]?.fortuneMute === true,
  };
  if (rateLimit && typeof rateLimit === "object") {
    annotated.rateLimit = {
      perUserPerMin: rateLimit.perUserPerMin,
      globalPerHour: rateLimit.globalPerHour,
      maxQuestionLen: rateLimit.maxQuestionLen,
    };
  }
  return annotated;
}
