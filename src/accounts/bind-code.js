// QQ binding codes and replies (#213, #368, #852). One copy for the bot's BindingService, the routing DO and
// the host relay. No Node modules: the connector Worker bundles this file and the relay runs it as plain JS.
// Nothing here logs.

/**
 * Staging codes start with this character so the other process can drop them without opening the
 * store (#368). Production codes stay 8 characters; do not prefix those or codes already issued
 * stop matching.
 */
export const STAGING_BIND_PREFIX = "S";
export const BIND_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
const CODE = new RegExp(`^[${BIND_ALPHABET}]{8}$`);
/** A bare code is the whole message, so it must not look like a word: codes always mix letters and digits. */
export const isBindCode = (s) => CODE.test(s) && /[2-9]/.test(s) && /[A-Z]/.test(s);

/**
 * A code alone or after "绑定", or "确认". Case is ignored and the page's ABCD-EFGH hyphen is optional.
 * Staging's extra leading S is also optional in that hyphen (#368): S-ABCD-EFGH and SABCD-EFGH.
 */
export function parseBindMessage(text) {
  const t = String(text ?? "").trim();
  if (t === "确认") return { kind: "confirm" };
  const m = /^(?:绑定\s*)?([sS])?-?([A-Za-z0-9]{4})-?([A-Za-z0-9]{4})$/.exec(t);
  if (!m) return null;
  const body = `${m[2]}${m[3]}`.toUpperCase();
  if (!isBindCode(body)) return null;
  const source = m[1] ? "staging" : "production";
  return { kind: "bind", code: source === "staging" ? `${STAGING_BIND_PREFIX}${body}` : body, source };
}

/** Only plain text: a binding message with images, replies or forwards is not a binding message. */
export function plainBindText(event) {
  const segments = Array.isArray(event?.message) ? event.message : null;
  if (!segments || !segments.length || segments.some((s) => s?.type !== "text")) return null;
  return segments.map((s) => String(s.data?.text ?? "")).join("");
}

/**
 * Whether binding codes are answered from the cloud (#852). One rule for the routing DO (Worker variable
 * CLOUD_BINDING), the bot and the host relay (bot config cloudBinding): staging is on unless switched off,
 * production only when switched on (staging 上新功能默认打开). true / "on" and false / "off";
 * anything else is the environment's default. The switch exists for opening production and for rollback.
 */
export function cloudBindingEnabled(value, environment) {
  if (value === true || value === "on") return true;
  if (value === false || value === "off") return false;
  return environment === "staging";
}

/** Every reply the binding flow can send. Nothing else may go out as a binding reply (#852). */
export const BIND_REPLIES = Object.freeze({
  expired: "绑定码不正确或已过期，请在网页上重新生成。",
  qqTaken: "这个 QQ 已经绑定了其他账号。请先在原账号的网页上解除绑定。",
  lookupFailed: "暂时无法确认群成员身份，请稍后再试。",
  notMember: "只有群成员可以绑定。请确认你仍在群里。",
  confirmTimeout: "确认已超时，请在网页上重新生成绑定码。",
  already: "这个 QQ 或网页账号已经有绑定了，未做更改。",
  bound: "绑定成功。网页刷新后即可使用群友功能；需要时可以在网页上解除绑定。",
});
const PROMPT_HEAD = "你正在把这个 QQ 绑定到网页账号 ";
const PROMPT_TAIL = "。确认是你本人的账号，请在 5 分钟内回复“确认”。不是你本人操作的话，忽略这条消息即可。";
/** The confirmation prompt, with the account's masked email. */
export const bindPrompt = (maskedEmail) => `${PROMPT_HEAD}${maskedEmail}${PROMPT_TAIL}`;
const FIXED = new Set(Object.values(BIND_REPLIES));

/** One of the replies above. The prompt's email part is the masked form: no spaces, no 。, at most 320 characters. */
export function isBindReply(text) {
  if (typeof text !== "string") return false;
  if (FIXED.has(text)) return true;
  if (!text.startsWith(PROMPT_HEAD) || !text.endsWith(PROMPT_TAIL)) return false;
  const email = text.slice(PROMPT_HEAD.length, text.length - PROMPT_TAIL.length);
  return /^[^\s。]{3,320}$/.test(email) && email.includes("***@");
}

/** For counting only: which step a reply belongs to. */
export function bindReplyKind(text) {
  if (text === BIND_REPLIES.bound) return "done";
  if (text.startsWith(PROMPT_HEAD)) return "waiting";
  return "refused";
}
