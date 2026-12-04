/**
 * 防复读（撤回复读）的判断，不依赖 Node。bot（src/anti-repeat.ts）和路由 DO（connector/worker/index.js，#334）用同一份。
 * 内容身份只比较保守的几种段；图片只认内容 MD5。判断是同步的，快速连发不会越过阈值。
 */

/** Conservative identity material: never compare only the caption of different/unknown media. Null when not comparable. */
export function repeatMaterial(message) {
  if (!Array.isArray(message) || !message.length) return null;
  const parts = [];
  for (const segment of message) {
    const d = segment?.data ?? {};
    let value;
    switch (segment?.type) {
      case "text":
        value = String(d.text ?? "");
        if (parts.at(-1)?.[0] === "text") { parts.at(-1)[1] += value; continue; }
        break;
      case "face": value = String(d.id ?? ""); break;
      case "at": value = String(d.qq ?? ""); break;
      case "reply": value = String(d.id ?? ""); break;
      case "image": {
        // NapCat image file names commonly contain a content MD5. Signed URLs,
        // per-message file_id and generic filenames are NOT content identities.
        const md5 = String(d.md5 ?? "").match(/^[a-f0-9]{32}$/i)?.[0]
          ?? String(d.file ?? "").match(/(?:^|[^a-f0-9])([a-f0-9]{32})(?:[^a-f0-9]|$)/i)?.[1];
        if (!md5) return null;
        value = md5.toLowerCase();
        break;
      }
      default: return null;
    }
    if (!value) return null;
    parts.push([segment.type, value]);
  }
  if (!parts.some(([type, value]) => type !== "text" || value.trim())) return null;
  return JSON.stringify(parts);
}

const NONE = () => ({ triggered: false, deleteIds: [], warn: false });

/** One streak per enabled group, regardless of sender. Fourth copy deletes all four.
 * Different content resets the streak; later copies in the same streak delete individually.
 * Synchronous decisions precede async deletion so rapid arrivals cannot race the threshold.
 */
export class RepeatStreaks {
  /** @param groups enabled group ids, or a predicate; @param keyOf content identity (default: repeatMaterial) */
  constructor(groups, keyOf = repeatMaterial) {
    this.enabled = typeof groups === "function" ? groups : (group) => groups.includes(group);
    this.keyOf = keyOf;
    this.streaks = new Map();
    this.seen = new Map();
  }

  observe(ev) {
    const group = Number(ev.group_id);
    if (ev.post_type !== "message" || ev.message_type !== "group" || !this.enabled(group)) return NONE();
    if (Number(ev.self_id) === Number(ev.user_id)) return NONE();
    const id = Number(ev.message_id);
    if (ev.message_id == null || !Number.isSafeInteger(id) || id === 0) return NONE();
    const eventKey = `${group}:${id}`;
    if (this.seen.has(eventKey)) return NONE();
    this.seen.set(eventKey, true);
    if (this.seen.size > 4096) this.seen.delete(this.seen.keys().next().value);
    const key = this.keyOf(ev.message);
    if (!key) { this.streaks.delete(group); return NONE(); }
    const current = this.streaks.get(group);
    if (!current || current.key !== key) {
      this.streaks.set(group, { key, ids: [id], triggered: false });
      return NONE();
    }
    if (current.triggered) return { triggered: true, deleteIds: [id], warn: false };
    current.ids.push(id);
    if (current.ids.length <= 3) return NONE();
    current.triggered = true;
    const deleteIds = current.ids;
    current.ids = []; // bounded even for a never-ending flood
    return { triggered: true, deleteIds, warn: true };
  }
}

const acknowledged = (result) => result?.status === "ok" && (result.retcode == null || result.retcode === 0);
const failure = (result, fallback) => {
  const error = new Error(result?.wording ?? result?.message ?? result?.code ?? fallback);
  // #1147 失败原因：retcode 优先，没有就用动作结果的 code；调用方只记这两个，不记 wording。
  error.retcode = result?.retcode ?? null;
  error.resultCode = result?.code ?? null;
  return error;
};

/** 失败原因的短标签（只含 a-z0-9_），用来分计数，区分「没权限」「被影子模式拒绝」「没连上」。 */
export function failureReason(error) {
  const raw = error?.retcode != null && error.retcode !== 0 ? `retcode_${error.retcode}` : error?.resultCode != null ? `code_${error.resultCode}` : "error";
  return String(raw).toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 40);
}

/** Warn only on the fourth copy, after all withdrawal attempts settle. The decision
 * reserves the warning synchronously; later arrivals and our own warning cannot repeat it.
 */
export async function moderateRepeats(decision, groupId, call, report) {
  if (!decision.triggered) return;
  await withdrawRepeats(decision.deleteIds, call, report);
  if (!decision.warn) return;
  const result = await call("send_group_msg", {
    group_id: groupId,
    message: [{ type: "text", data: { text: "本群禁止复读" } }],
  });
  if (!acknowledged(result)) throw failure(result, "复读警告发送失败");
}

/** A failed withdrawal never prevents attempts to withdraw the other messages. */
export async function withdrawRepeats(ids, call, report) {
  await Promise.all(ids.map(async (id) => {
    try {
      const result = await call("delete_msg", { message_id: id });
      if (!acknowledged(result)) throw failure(result, "撤回未确认成功");
      report(id);
    } catch (error) { report(id, error); }
  }));
}
