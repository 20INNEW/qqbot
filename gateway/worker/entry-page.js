// 答案页 /a/<id>-<短名>（#794）。
// 答案读的是访客同一条公开接口（路由组在 Worker 时读 D1，回源时读源站），不带访客 cookie，
// 所以这里只看得到匿名访客能看的答案。规范路径用接口里的 `path`，这里不再算短名。
import { ENTRY_CANONICAL_PATH, legacyEntryId, parseEntryPermalink } from "../lib/entry-permalink.js";
import { applyQaDocument, entryDocument } from "../lib/qa-document.js";
import { entryGeo } from "../lib/geo-jsonld.js";
import { documentResponse, loadPublic, missingResponse, redirect301 as redirect } from "./page-render.js";

import { CACHEABLE_MARK } from "./html-edge-cache.js";

/** 问答页、Markdown、旧精华跳转仍用这一次 3 秒。/a/ 的 HTML 改成下面两次 1.5 秒（#1695）。 */
const LOOKUP_MS = 3_000;
/** 单次上限。只在超时后再试一次，两次加起来仍是 3 秒。 */
export const ENTRY_LOOKUP_ATTEMPT_MS = 1_500;
export const ENTRY_LOOKUP_ATTEMPTS = 2;
const BODY_MAX = 256 * 1024;
/**
 * 全站 HTML 规则会把处理函数自己的 Cache-Control 盖成 `public, max-age=0, must-revalidate`。
 * 读不到的答案页靠这个标记让 withHeaders 改回 no-store，标记在发出前删掉。见 #1695。
 */
export const ENTRY_UNAVAILABLE_MARK = "x-qqbot-entry-unavailable";
const RETRY_AFTER_S = "30";

/** 这个地址要查的答案 id：`/a/...` 或单独的 `/entries?id=`。 */
export function entryPageId(pathname, search) {
  return parseEntryPermalink(pathname)?.id ?? legacyEntryId(pathname, search);
}

/** found：公开的答案；missing：接口明确说不存在或已撤下（404）；unknown：读不到。`detail` 带上 reason，供 /a/ 决定要不要重试。 */
export async function lookupEntry(id, load, { timeoutMs = LOOKUP_MS, attempts = 1 } = {}) {
  const validate = (json) => {
    const entry = json?.items?.[0];
    if (!entry || typeof entry.id !== "string") return undefined;
    // Exact id, or a unique prefix the entries API already resolved to this row (#1676).
    const same = entry.id === id || (id.length >= 8 && id.length < entry.id.length && entry.id.toLowerCase().startsWith(id.toLowerCase()));
    if (!same || typeof entry.title !== "string" || typeof entry.path !== "string" || !ENTRY_CANONICAL_PATH.test(entry.path)) return undefined;
    return entry;
  };
  const path = `/api/public/entries?id=${encodeURIComponent(id)}`;
  const tries = Math.max(1, attempts);
  let last = { kind: "unknown", reason: "throw" };
  for (let attempt = 1; attempt <= tries; attempt++) {
    last = await loadPublic(load, path, { timeoutMs, bodyMax: BODY_MAX, validate, detail: true });
    if (last.kind !== "unknown") return last.kind === "found" ? { kind: "found", entry: last.data } : last;
    if (last.reason !== "timeout" || attempt === tries) return { ...last, attempts: attempt };
    // 只有超时再试。5xx、429、内容不对再读一次也不会变成另一份数据。
    console.log({ event: "entry_page_lookup_retry", reason: "timeout", attempt: attempt + 1 });
  }
  return { ...last, attempts: tries };
}

/** 读不到：503，不发外壳。no-store 让 CDN 不能按页面 URL 把这次失败存下来。 */
export function entryUnavailable(request, found) {
  console.error({
    event: "entry_page_unavailable",
    reason: typeof found?.reason === "string" ? found.reason : "unknown",
    status: Number.isInteger(found?.status) ? found.status : 0,
    attempts: Number.isInteger(found?.attempts) ? found.attempts : 1,
  });
  return new Response(request.method === "HEAD" ? null : "答案暂时不可用", {
    status: 503,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "cdn-cache-control": "no-store",
      "retry-after": RETRY_AFTER_S,
      [ENTRY_UNAVAILABLE_MARK]: "1",
    },
  });
}

export function samePath(url, canonical) {
  if (url.search) return false;
  try { return url.pathname === new URL(canonical, url.origin).pathname; } catch { return false; }
}

/**
 * 找到时：不是规范地址就 301；是规范地址就在外壳里写标题、描述、canonical、Open Graph 和正文。
 * 不存在或已撤下：外壳照发，状态码 404。读不到：503，纯文本，`Retry-After`，`Cache-Control: no-store`（#1695）。
 * 超时用短上限再试一次；5xx、429、内容不对不重试。
 * `shell()` 返回 index.html 的响应；`origin` 是站点 https 源，可以为空。`mcp`：/mcp 打开时，正文末尾写接入 MCP 的入口（#1188）。
 */
export async function serveEntryPage(request, {
  load, shell, origin, noindex, mcp = false, time = (_name, work) => work,
  lookupTimeoutMs = ENTRY_LOOKUP_ATTEMPT_MS, lookupAttempts = ENTRY_LOOKUP_ATTEMPTS,
}) {
  const url = new URL(request.url);
  const id = entryPageId(url.pathname, url.search);
  const found = await time("lookup", lookupEntry(id, load, { timeoutMs: lookupTimeoutMs, attempts: lookupAttempts }));
  if (found.kind === "unknown") return entryUnavailable(request, found);
  if (found.kind === "found" && !samePath(url, found.entry.path)) return redirect(request, found.entry.path);
  const res = await time("shell", shell());
  if (found.kind === "missing") return missingResponse(res);
  if (found.kind !== "found" || request.method !== "GET" || res.status !== 200) return res;
  const href = origin ? `${origin}${found.entry.path}` : found.entry.path;
  // #795：Article JSON-LD，首屏一行出处和日期，链接回第一条原始讨论。
  // #1507：写进了公开正文才打缓存标记，供边缘缓存收；标记在发出前删掉。
  const out = documentResponse(res, applyQaDocument(await res.text(), entryDocument(found.entry, href, noindex, `${href}.md`, { ...entryGeo(found.entry, href, origin), mcp })));
  out.headers.set(CACHEABLE_MARK, "1");
  return out;
}
