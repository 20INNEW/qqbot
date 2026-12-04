// 旧精华地址（#906）。精华退出访客端以后，这两个地址只做跳转，不再是前端页面。
// `/k/<id>`：精华迁成的答案 id 固定是 `knowledge-<精华 id>`，按答案页 `/a/` 同一条公开接口读
// （entry-page.js 的 lookupEntry：路由组在 Worker 时读 D1，回源时读源站），看得到就 301 到它的规范地址，接口说不存在或已撤下就 301 到 `/topics`。
// 读不到（超时、5xx）时 302 到 `/a/knowledge-<id>`，由答案页自己再查一次，不把一次失败写进浏览器的永久跳转缓存。
// `/knowledge`：301 到推荐列表 `/topics?filter=picks`，搜索词 `q` 保留。
import { ENTRY_ID } from "../lib/entry-permalink.js";
import { lookupEntry } from "./entry-page.js";

const KNOWLEDGE_ITEM = /^\/k\/([A-Za-z0-9-]{1,64})$/;
export const PICKS_LIST = "/topics?filter=picks";

/** `/k/<id>` 里的精华 id；不是这个形状时 undefined。 */
export function knowledgeItemId(pathname) {
  return KNOWLEDGE_ITEM.exec(pathname)?.[1];
}

export const isLegacyKnowledgePath = (pathname) => pathname === "/knowledge" || knowledgeItemId(pathname) !== undefined;

/** `/knowledge?q=` 的去处。其它参数丢掉。 */
export function picksLocation(search) {
  const q = new URLSearchParams(search).get("q")?.trim();
  return q ? `${PICKS_LIST}&${new URLSearchParams({ q })}` : PICKS_LIST;
}

const moved = (request, status, location) => new Response(request.method === "HEAD" ? null : "", { status, headers: { "content-type": "text/plain; charset=utf-8", Location: location } });

/** 只接 GET、HEAD 和 `isLegacyKnowledgePath` 为真的路径。`load(path)` 返回这条公开接口的 Response。 */
export async function redirectLegacyKnowledge(request, load) {
  const url = new URL(request.url);
  if (url.pathname === "/knowledge") return moved(request, 301, picksLocation(url.search));
  const id = `knowledge-${knowledgeItemId(url.pathname)}`;
  if (!ENTRY_ID.test(id)) return moved(request, 301, "/topics");
  const found = await lookupEntry(id, load);
  if (found.kind === "found") return moved(request, 301, found.entry.path);
  if (found.kind === "missing") return moved(request, 301, "/topics");
  return moved(request, 302, `/a/${id}`);
}
