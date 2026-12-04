/**
 * #1742 云上模式：只允许放行到 CLOUD_GROUPS 的发送、撤回复读、算命禁言、绑定回复以及读取动作。
 * #723 按群放开：列入「云上群」名单的群，只放开往这个群发群消息（send_group_msg、send_group_forward_msg）。
 * #334 撤回复读：另外放开撤回这一侧自己收到过的云上群消息（delete_msg，见 CloudMessages）。
 * #334 算命禁言：另外放开对这一侧收到过发言的云上群成员禁言 24 小时（set_group_ban，见 CloudMessages）。
 * #882 回发群文件：upload_group_file 也只到名单里的群，参数只能是群号、本群存档对象的 r2Key 和文件名，不能带本机路径。
 * 名单以外的群、私聊和其他写操作仍一律拒绝。两道拒绝各自读自己的名单：
 *   - 路由 DO：connector Worker 的 CLOUD_GROUPS（控制台里的变量或密钥）；
 *   - 转发程序：bot 配置（config.json / config.override.json）的 cloudGroups，和 bot 读同一份。
 * 两边都列上才发得出去；任意一边去掉就停。
 * 放在这里而不是 worker/index.js：Worker 的入口文件只能导出处理函数和类，导出常量会让 workerd 拒绝加载。
 */
import { mediaKeyMatches } from "./media-keys.js";

export const MODE = "cloud";

/** 按群放开时唯一允许的发送动作。 */
export const GROUP_SEND_ACTIONS = new Set(["send_group_msg", "send_group_forward_msg", "upload_group_file"]);

/** Same shape as the archive's file names (src/group-files/rows.ts): no control characters or path separators. */
const FILE_NAME = /^[^\x00-\x1f\x7f/\\:]{1,1024}$/;

/**
 * #882: what a cloud upload may carry. The connector host turns the key into a temporary file itself
 * (connector/host/media.js); a `file` from the cloud would name a path on that machine, so it is never accepted.
 */
function uploadParamsOk(params, group) {
  if (!params || typeof params !== "object" || Object.keys(params).some((k) => k !== "group_id" && k !== "r2Key" && k !== "name")) return false;
  return typeof params.name === "string" && FILE_NAME.test(params.name) && params.name !== "." && params.name !== ".."
    && mediaKeyMatches(params.r2Key, { kind: "group", id: group }, "file");
}

/**
 * Cloud `send_group_msg` image segments must reference a group-scoped `r2Key` in MEDIA_BUCKET, never a host path
 * or arbitrary URL. At most 4 image segments per message.
 */
function messageMediaOk(params, group) {
  const parts = params?.message;
  if (!Array.isArray(parts)) return true;
  let images = 0;
  for (const seg of parts) {
    if (!seg || typeof seg !== "object" || seg.type !== "image") continue;
    images++;
    if (images > 4) return false;
    const data = seg.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    const keys = Object.keys(data);
    if (keys.length !== 1 || keys[0] !== "r2Key") return false;
    if (!mediaKeyMatches(data.r2Key, { kind: "group", id: group }, "image")) return false;
  }
  return true;
}

const GROUP_ID = /^[1-9][0-9]{0,18}$/;

/**
 * 云上群名单。接受数组（bot 配置）或逗号、空白分隔的字符串（Worker 变量）。
 * 不合法的项直接丢掉：名单只会变短，不会因为格式问题放开别的群。
 */
export function cloudGroupSet(value) {
  const items = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\s,]+/) : [];
  const out = new Set();
  for (const item of items) {
    const text = typeof item === "number" && Number.isSafeInteger(item) ? String(item) : typeof item === "string" ? item.trim() : "";
    if (GROUP_ID.test(text)) out.add(text);
  }
  return out;
}

/** 这个发送动作能否放行：只有群消息，且目标群在名单里。 */
export function groupSendAllowed(action, params, groups) {
  if (!GROUP_SEND_ACTIONS.has(action) || !groups || groups.size === 0) return false;
  const group = params?.group_id;
  const text = typeof group === "number" && Number.isSafeInteger(group) ? String(group) : typeof group === "string" ? group : "";
  if (!GROUP_ID.test(text) || !groups.has(text)) return false;
  if (action === "upload_group_file") return uploadParamsOk(params, text);
  if (action === "send_group_msg") return messageMediaOk(params, text);
  return true;
}

const MESSAGE_ID = /^-?[1-9][0-9]{0,18}$/;
export const messageKey = (value) => {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : "";
  return MESSAGE_ID.test(text) ? text : "";
};

/**
 * #334 撤回复读和算命禁言：最近收到的云上群消息（message_id → 群号和发言人），上限 4096 条。delete_msg 的参数里没有群号，
 * 两道关口各自用自己收到的事件判断这条消息是不是云上群的、禁言的人是不是在那个群里说过话，不信任调用方。内存里是缓存，路由 DO 把它写进自己的 SQLite（#1147），休眠驱逐后重建时读回。
 */
export class CloudMessages {
  constructor(limit = 4096) { this.limit = limit; this.ids = new Map(); }
  /** Remember a group message from a group on the list. */
  note(event, groups) {
    if (event?.post_type !== "message" || event.message_type !== "group" || !groups || !groups.size) return;
    const group = typeof event.group_id === "number" || typeof event.group_id === "string" ? String(event.group_id) : "";
    const id = messageKey(event.message_id);
    if (!id || !GROUP_ID.test(group) || !groups.has(group)) return;
    const user = typeof event.user_id === "number" || typeof event.user_id === "string" ? String(event.user_id) : "";
    this.ids.delete(id);
    this.ids.set(id, { group, user: GROUP_ID.test(user) ? user : "" });
    if (this.ids.size > this.limit) this.ids.delete(this.ids.keys().next().value);
  }
  /** delete_msg is allowed only for a message this side saw arrive in a group that is still on the list. */
  deleteAllowed(action, params, groups) {
    if (action !== "delete_msg" || !groups || !groups.size) return false;
    const seen = this.ids.get(messageKey(params?.message_id));
    return !!seen && groups.has(seen.group);
  }
  /** set_group_ban only for the fortune rule: 24 hours, a cloud group, a member this side saw speak there recently. */
  banAllowed(action, params, groups) {
    if (action !== "set_group_ban" || !groups || !groups.size || params?.duration !== 86400) return false;
    const group = String(params.group_id ?? ""), user = String(params.user_id ?? "");
    if (!GROUP_ID.test(group) || !GROUP_ID.test(user) || !groups.has(group)) return false;
    for (const seen of this.ids.values()) if (seen.group === group && seen.user === user) return true;
    return false;
  }
  /** Either of the two writes above. */
  allows(action, params, groups) { return this.deleteAllowed(action, params, groups) || this.banAllowed(action, params, groups); }
}
