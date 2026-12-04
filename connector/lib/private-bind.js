// #852 绑定码私信上云：QQ 私聊问答已下线，路由 DO 只收「绑定码」和随后的「确认」两种私信，其余私信一律丢弃。
// 规则和 bot 同一份（src/accounts/binding.ts 的 BindingService，码的格式和回复句式在 src/accounts/bind-code.js）。
// 这里只放不依赖 TypeScript 的部分，转发程序和 node 测试都能直接加载；BindingService 由 worker/bind.js 在 Worker 里构造。
// 不记录消息内容、QQ 号或邮箱，只按日计数。
import { cloudGroupSet } from "./mode.js";
import { isBindReply, parseBindMessage, plainBindText } from "../../src/accounts/bind-code.js";
export { bindReplyKind } from "../../src/accounts/bind-code.js";

/** 路由 DO 登记一条绑定回复后，多久内必须发出。超时就作废，不补发。 */
export const BIND_REPLY_TTL_MS = 60_000;
/** 转发程序：最近发过绑定码形状私信的人，多久内可以收到绑定回复。和 staging 的私聊回复窗口一样是 10 分钟。 */
export const BIND_WINDOW_MS = 10 * 60_000;
const LOOKUP_TIMEOUT_MS = 10_000;
const QQ_ID = /^[1-9][0-9]{4,11}$/;
const idText = (v) => (typeof v === "number" && Number.isSafeInteger(v)) || typeof v === "string" ? String(v) : "";

/** PUBLIC_GROUPS：和调度 Worker 同义，逗号或空白分隔的群号，在控制台设成密钥。成员身份只认这些群。 */
export const publicGroupList = (value) => [...cloudGroupSet(value)].map(Number);

/**
 * 路由 DO 这一侧的开关和配置。默认打开，设为 CLOUD_BINDING=off 时关闭（#852, #1742）。
 * 关着时私聊照旧只计数。开着但缺 DB、ACCOUNT_SECRET（至少 32 个字符，和 gateway 同值）或 PUBLIC_GROUPS 时是 not_configured：不处理，也不回复。
 */
export function bindingState(env) {
  if (env?.CLOUD_BINDING === "off" || env?.CLOUD_BINDING === false) return "off";
  const ok = typeof env?.DB?.prepare === "function" && typeof env?.ACCOUNT_SECRET === "string" && env.ACCOUNT_SECRET.length >= 32
    && publicGroupList(env?.PUBLIC_GROUPS).length > 0;
  return ok ? "on" : "not_configured";
}

const textMessage = (message) => Array.isArray(message) && message.length === 1 && message[0]?.type === "text"
  && message[0].data && typeof message[0].data.text === "string" ? message[0].data.text : null;

/**
 * 绑定回复的放行登记，只在路由 DO 的内存里。绑定处理在发出之前登记「发给谁、发什么」，act 只放行逐字一致的那一条，用一次就作废。
 * 这样即使 act 被别的路径调用，也发不出别的私聊。DO 重启后登记清空，只会少发，不会多发。
 */
export class BindReplies {
  constructor(now = Date.now) { this.now = now; this.pending = new Map(); }
  allow(userId, groupId, text) {
    const user = idText(userId);
    if (!QQ_ID.test(user) || !isBindReply(text)) return false;
    this.pending.set(user, { group: groupId === undefined ? "" : idText(groupId), text, until: this.now() + BIND_REPLY_TTL_MS });
    if (this.pending.size > 1000) this.pending.delete(this.pending.keys().next().value);
    return true;
  }
  /** send_private_msg 给登记过的人、带登记过的群（或都不带）、内容逐字一致。放行即作废。 */
  take(action, params) {
    if (action !== "send_private_msg" || !params || typeof params !== "object") return false;
    const user = idText(params.user_id);
    const entry = this.pending.get(user);
    if (!entry || entry.until <= this.now()) { if (entry) this.pending.delete(user); return false; }
    const group = params.group_id === undefined ? "" : idText(params.group_id);
    const keys = Object.keys(params).filter((k) => k !== "user_id" && k !== "group_id" && k !== "message");
    if (keys.length || group !== entry.group || textMessage(params.message) !== entry.text) return false;
    this.pending.delete(user);
    return true;
  }
}

/** 临时会话的回复群：和 bot 的 replyGroup 一样，先用事件里的公开群，否则第一个公开群。BIND_REPLY=private 时不带群。 */
export function bindReplyParams(event, text, groups, mode) {
  const params = { user_id: Number(event.user_id), message: [{ type: "text", data: { text } }] };
  if (mode === "private") return params;
  for (const g of [event?.group_id, event?.sender?.group_id, event?.temp_source]) if (groups.includes(Number(g))) return { ...params, group_id: Number(g) };
  return groups.length ? { ...params, group_id: groups[0] } : params;
}

/** 群成员身份：经路由 DO 自己的 get_group_member_info。OK 且是这个人才算；REJECTED 不是；其他结果抛出，按「暂时无法确认」回复。 */
export function routerMemberLookup(act) {
  return async (group, qqId) => {
    const res = await act({ action: "get_group_member_info", params: { group_id: group, user_id: qqId, no_cache: true }, timeoutMs: LOOKUP_TIMEOUT_MS });
    if (res?.code === "OK") return Number(res?.data?.user_id) === qqId;
    if (res?.code === "REJECTED") return false;
    throw new Error("lookup_failed");
  };
}

/**
 * 处理一条私信。binder 是 BindingService（只用 intercepts 和 handleMessage）；send(text) 发出回复；count(kind) 计数。
 * - 不是纯文本绑定码或「确认」：private_dropped，不回复；
 * - 另一个环境的码：bind_foreign；对不上本环境账号库的码、没有待确认时的「确认」：bind_miss。都不回复（#284、#368）；
 * - 其余按 BindingService 的结果回复一次，结果不明不重发。
 */
export async function handlePrivateBind({ event, environment, binder, send, count }) {
  const qqId = Number(event?.user_id);
  const text = plainBindText(event);
  const parsed = text === null ? null : parseBindMessage(text);
  if (!parsed || !Number.isSafeInteger(qqId) || qqId <= 0) { count("private_dropped"); return; }
  if (parsed.kind === "bind" && parsed.source !== environment) { count("bind_foreign"); return; }
  let reply;
  try {
    if (!await binder.intercepts(qqId, text)) { count("bind_miss"); return; }
    reply = await binder.handleMessage(qqId, text);
  } catch { count("bind_failed"); return; }
  if (!reply) { count("bind_miss"); return; }
  await send(reply);
}

/**
 * 转发程序这一侧：最近发过绑定码形状私信的人。只在开关打开时记（bot 配置的 cloudBinding，规则同 cloudBindingEnabled）。上限 1000 人，只在内存里。
 */
export class RecentBinders {
  constructor() { this.seen = new Map(); }
  note(event, now = Date.now()) {
    if (event?.post_type !== "message" || event.message_type !== "private") return;
    const text = plainBindText(event);
    if (text === null || !parseBindMessage(text)) return;
    const user = idText(event.user_id);
    if (!QQ_ID.test(user)) return;
    this.seen.delete(user);
    this.seen.set(user, now);
    for (const [id, at] of this.seen) { if (now - at < BIND_WINDOW_MS && this.seen.size <= 1000) break; this.seen.delete(id); }
  }
  recent(userId, now = Date.now()) { return now - (this.seen.get(idText(userId)) ?? -Infinity) < BIND_WINDOW_MS; }
}

/**
 * 转发程序在影子模式下唯一放行的私聊：send_private_msg 给最近发过绑定码形状私信的人，内容是绑定回复的固定句式，
 * 带的群（临时会话）必须是 bot 配置里的群。没有别的参数。
 */
export function bindReplyAllowed(action, params, binders, groups, now = Date.now()) {
  if (action !== "send_private_msg" || !binders || !params || typeof params !== "object") return false;
  const keys = Object.keys(params).filter((k) => k !== "user_id" && k !== "group_id" && k !== "message");
  if (keys.length || !binders.recent(params.user_id, now) || !isBindReply(textMessage(params.message))) return false;
  return params.group_id === undefined || (Array.isArray(groups) && groups.map(Number).includes(Number(params.group_id)));
}
