// 群友点子墙（#1283）的纯规则，Worker 路由和前端测试共用。点子是一句话，不进知识库、不是 MCP 对象。
import { hasForbiddenIdentity } from "./weekly-picks.js";

export const IDEA_STATUSES = ["pending", "published", "withdrawn"];
export const PUBLIC_STATUS = "published";
export const TEXT_MAX = 200;
export const NICK_MAX = 20;
export const ANONYMOUS = "群友";
export const IDEA_LIST_PATH = "/ideas";

// 控制字符、零宽字符和双向控制字符（U+202A–202E、U+2066–2069、U+200E/F、U+061C）一律去掉：
// 它们能让一句话在页面上倒着显示或藏字。存和展示用 NFC，不用 NFKC，免得把全角标点改成半角；扫描另用 NFKC 折叠后的副本。
// 格式字符直接删掉（不换成空格），否则插在号码中间就能躲过扫描；换行等控制字符换成空格。
const FORMAT = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const clean = (value) => String(value).normalize("NFC").replace(FORMAT, "").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
const folded = (value) => value.normalize("NFKC");
// 链接、CQ 码不展示：点子只是文字，不能变成外链或带号码的消息码。
const LINK = /https?:\/\/|www\.|\[CQ:/i;

/** 管理员录入的一条点子。通过返回 { text, nick }（nick 空 = 匿名），不通过返回 { error }。号码、邮箱、微信、链接一律拒绝，不改写。 */
export function cleanIdea(input) {
  if (!input || typeof input !== "object") return { error: "参数无效" };
  if (typeof input.text !== "string" || (input.nick != null && typeof input.nick !== "string")) return { error: "参数无效" };
  const text = clean(input.text);
  const nick = input.nick == null ? "" : clean(input.nick);
  if (!text) return { error: "点子不能为空" };
  if (text.length > TEXT_MAX) return { error: `点子最多 ${TEXT_MAX} 个字` };
  if (nick.length > NICK_MAX) return { error: `昵称最多 ${NICK_MAX} 个字` };
  const scanText = folded(text), scanNick = folded(nick);
  if (LINK.test(scanText) || LINK.test(scanNick) || hasForbiddenIdentity(scanText) || hasForbiddenIdentity(scanNick)) return { error: "不要写号码、联系方式和链接" };
  return { text, nick };
}

/** 一行 idea_wall 变成公开的样子（只有 id、text、date；署名一律是页面上的「群友」）；不是 published，或者现在过不了扫描，就当不存在。日期只到天。 */
export function ideaView(row) {
  if (!row || row.status !== PUBLIC_STATUS || !Number.isSafeInteger(row.id) || row.id < 1) return undefined;
  // 公开页不显示录入的昵称（后台保留）：这里只扫文字，输出里没有 nick。
  const cleaned = cleanIdea({ text: row.text });
  if (cleaned.error) return undefined;
  const date = typeof row.submitted_at === "string" && /^\d{4}-\d{2}-\d{2}/.test(row.submitted_at) ? row.submitted_at.slice(0, 10) : undefined;
  return { id: row.id, text: cleaned.text, ...(date ? { date } : {}) };
}

/** 页面从公开接口读到的一条，渲染前再过一遍。 */
export function rescanIdea(item) {
  if (!item || typeof item !== "object") return undefined;
  return ideaView({ id: item.id, text: item.text, status: PUBLIC_STATUS, submitted_at: item.date });
}

/** 后台看的一行：任何状态都带原文，让管理员审。 */
export const ideaAdminRow = (row) => ({ id: row.id, text: row.text, nick: row.nick || ANONYMOUS, state: row.status, submittedAt: row.submitted_at, ...(row.reviewed_at ? { reviewedAt: row.reviewed_at } : {}) });
