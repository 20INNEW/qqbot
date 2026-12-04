/**
 * #1205: a group member rates a bot answer by quoting it and sending 有用 / 没用 (or 👍 / 👎); 撤销反馈 takes the mark back.
 * Shared by the connector and the group object so the router and the store read the same words.
 */
const MESSAGE_ID = /^-?[0-9]{1,19}$/;
const WORDS = new Map([
  ["有用", "up"], ["有帮助", "up"], ["👍", "up"],
  ["没用", "down"], ["没有用", "down"], ["没帮助", "down"], ["👎", "down"],
  ["撤销反馈", "clear"], ["取消反馈", "clear"],
]);

/**
 * The quoted message id and the mark of a group message that is only a reply segment, optional @ and one of the words
 * above; otherwise undefined. Anything else (more text, images, forwards) is an ordinary message.
 * @param {any} event
 * @returns {{ verdict: "up" | "down" | "clear", quotedId: string } | undefined}
 */
export function feedbackIntent(event) {
  if (!event || event.post_type !== "message" || event.message_type !== "group" || !Array.isArray(event.message)) return undefined;
  const replies = event.message.filter((part) => part && part.type === "reply");
  if (replies.length !== 1) return undefined;
  const quotedId = String(replies[0].data?.id ?? "");
  if (!MESSAGE_ID.test(quotedId)) return undefined;
  let text = "";
  for (const part of event.message) {
    if (!part || part.type === "reply" || part.type === "at") continue;
    if (part.type !== "text") return undefined;
    text += typeof part.data?.text === "string" ? part.data.text : "";
  }
  const verdict = WORDS.get(text.trim());
  return verdict ? { verdict, quotedId } : undefined;
}
