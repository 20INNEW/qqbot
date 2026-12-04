// 公开问答的永久链接。
// 短编号才是定位依据；短名只供阅读。不要改成拼音表，也不要在 href 里放未编码的汉字：
// 公开链接提取会在汉字处截断（src/dashboard/public-links.ts）。
// 联系方式先用 qa-document.js 的 stripContacts 去掉，再按词边界截断。不要在这里另写一套。
import { qaReadableQuestion, stripContacts } from "./qa-document.js";

export const QA_ID = /^[a-f0-9]{24}$/;
/** Stored short code: 8 hex, or longer only after a collision. Never 24. */
export const QA_CODE = /^[a-f0-9]{8,23}$/;
export const QA_CANONICAL_PATH = /^\/qa\/[a-f0-9]{8,23}-[A-Za-z0-9._~%-]+$/;
const SLUG_KEEP = 80;
const HAN = /^\p{Script=Han}$/u;

/** 从问题原文生成短名。同一标题永远得到同一个结果。空标题用 `fallback`（问答是 wenda）。
 *  超过 80 个保留字符时停在连字符上，不留半个词。
 *  答案地址（#794）也用这一套，见 entry-permalink.js。
 */
export function qaSlug(title, fallback = "wenda") {
  const source = stripContacts(String(title ?? "").normalize("NFKC"));
  let out = "";
  let pendingDash = false;
  let kept = 0;
  let cutMidWord = false;
  for (const ch of source) {
    const ascii = ch >= "a" && ch <= "z" || ch >= "A" && ch <= "Z" || ch >= "0" && ch <= "9";
    if (ascii || HAN.test(ch)) {
      if (kept >= SLUG_KEEP) { cutMidWord = true; break; }
      if (pendingDash && out) out += "-";
      pendingDash = false;
      out += ch >= "A" && ch <= "Z" ? ch.toLowerCase() : ch;
      kept++;
    } else if (out) {
      // 已经满 80 又遇到分隔符，说明上一个词是完整的，不能当成半截删掉。
      if (kept >= SLUG_KEEP) break;
      pendingDash = true;
    }
  }
  if (cutMidWord) {
    const boundary = out.lastIndexOf("-");
    if (boundary !== -1) out = out.slice(0, boundary);
  }
  return out || fallback;
}

/** 规范路径。`code` 是已分配的短编号。汉字按 UTF-8 百分号编码，浏览器地址栏仍显示汉字。 */
export function qaCanonicalPath(code, title) {
  if (!QA_CODE.test(code)) throw new Error("qa code");
  return `/qa/${code}-${encodeURIComponent(qaSlug(qaReadableQuestion(title)))}`;
}

function encodedPathname(pathname) {
  if (typeof pathname !== "string" || pathname.length > 2048 || pathname.includes("\\")) return undefined;
  try { return new URL(pathname, "https://qa.invalid").pathname; } catch { return undefined; }
}

/** `/qa/<8–23位hex>` 或带短名。24 位消息 id 不是短编号，见 `legacyQaPathId`。 */
export function parseQaPermalink(pathname) {
  const path = encodedPathname(pathname);
  if (!path) return undefined;
  const match = /^\/qa\/([a-fA-F0-9]{8,23})(?:-(.*))?$/.exec(path);
  if (!match) return undefined;
  return { code: match[1].toLowerCase(), slug: match[2] ?? "" };
}

/** 已经发出的 `/qa/<24位消息 id>`，可带短名。定位仍是这 24 位，由调用方换成短编号后 301。 */
export function legacyQaPathId(pathname) {
  const path = encodedPathname(pathname);
  if (!path) return undefined;
  const match = /^\/qa\/([a-fA-F0-9]{24})(?:-.*)?$/.exec(path);
  return match ? match[1].toLowerCase() : undefined;
}

/** 已经发出的问答详情：`/?view=qa&id=`、`/index.html?view=qa&id=`、`/discussions?id=`。 */
export function legacyQaId(pathname, search) {
  const path = encodedPathname(pathname);
  if (path !== "/" && path !== "/index.html" && path !== "/discussions") return undefined;
  const params = new URLSearchParams(typeof search === "string" ? search : "");
  if (params.getAll("id").length !== 1) return undefined;
  const id = (params.get("id") ?? "").toLowerCase();
  if (!QA_ID.test(id)) return undefined;
  // 只有单独的 ?id= 才是旧详情。带搜索、发言人等条件时，这是问答列表，不跳转。
  if (path === "/discussions") {
    const keys = [...new Set(params.keys())];
    return keys.length === 1 && keys[0] === "id" ? id : undefined;
  }
  return params.getAll("view").length === 1 && params.get("view") === "qa" ? id : undefined;
}

export function isCanonicalQaPath(pathname, search, canonical) {
  if (search) return false;
  const path = encodedPathname(pathname);
  const expected = encodedPathname(canonical);
  return !!path && path === expected;
}

/**
 * 旧详情或短名不对时返回规范路径；已经是规范地址、或这条问答不存在时返回 undefined。
 * `canonical` 为 null 表示这条地址不是一条公开问答。短编号路径只会跳到同一短编号。
 */
export function qaRedirectTarget(pathname, search, canonical) {
  const legacyQuery = legacyQaId(pathname, search);
  const legacyPath = legacyQaPathId(pathname);
  const parsed = parseQaPermalink(pathname);
  if (!legacyQuery && !legacyPath && !parsed) return undefined;
  if (!canonical || !QA_CANONICAL_PATH.test(canonical)) return undefined;
  if (parsed && !canonical.startsWith(`/qa/${parsed.code}-`)) return undefined;
  if (!legacyQuery && !legacyPath && isCanonicalQaPath(pathname, search, canonical)) return undefined;
  return canonical;
}
