// 答案（条目）的规范地址 /a/<id>-<短名>（#794）。
// 定位只认 id，短名只供阅读，规则和问答相同（qaSlug），空标题用 daan。
// 条目 id 是 UUID；UUID 之外的 id（测试和旧数据）没有短名，规范地址就是 /a/<id>，否则分不清 id 和短名的边界。
import { qaSlug } from "./qa-permalink.js";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const ENTRY_ID = /^[\w-]{1,64}$/;
const UUID_ID = new RegExp(`^${UUID}$`);
const UUID_HEAD = new RegExp(`^(${UUID})(?:-(.*))?$`, "i");
export const ENTRY_CANONICAL_PATH = new RegExp(`^/a/(?:${UUID}-[A-Za-z0-9._~%-]+|[\\w-]{1,64})$`);

/** 规范路径。汉字按 UTF-8 百分号编码，浏览器地址栏仍显示汉字。
 *  不合规则的 id 不抛错（一条坏数据不能让整个列表 503），退回旧地址，sitemap 不收它。 */
export function entryCanonicalPath(id, title) {
  if (typeof id !== "string" || !ENTRY_ID.test(id)) return `/entries?id=${encodeURIComponent(String(id ?? ""))}`;
  return UUID_ID.test(id) ? `/a/${id}-${encodeURIComponent(qaSlug(title, "daan"))}` : `/a/${id}`;
}

function encodedPathname(pathname) {
  if (typeof pathname !== "string" || pathname.length > 2048 || pathname.includes("\\")) return undefined;
  try { return new URL(pathname, "https://entry.invalid").pathname; } catch { return undefined; }
}

/** `/a/<uuid>`、`/a/<uuid>-<任意短名>`，或没有短名的 `/a/<id>`。返回要查的 id。 */
export function parseEntryPermalink(pathname) {
  const path = encodedPathname(pathname);
  const seg = path && /^\/a\/([^/]+)$/.exec(path)?.[1];
  if (!seg) return undefined;
  const uuid = UUID_HEAD.exec(seg);
  if (uuid) return { id: uuid[1].toLowerCase(), slug: uuid[2] ?? "" };
  return ENTRY_ID.test(seg) ? { id: seg, slug: "" } : undefined;
}

/** 已经发出的 `/entries?id=<id>`。只认单独的 id；带筛选条件时是答案列表，不跳转。 */
export function legacyEntryId(pathname, search) {
  if (encodedPathname(pathname) !== "/entries") return undefined;
  const params = new URLSearchParams(typeof search === "string" ? search : "");
  const keys = [...params.keys()];
  if (keys.length !== 1 || keys[0] !== "id") return undefined;
  const id = params.get("id") ?? "";
  return ENTRY_ID.test(id) ? id : undefined;
}
