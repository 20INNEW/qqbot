// 每周精选的公开页 /weekly 和 /weekly/<周一日期>（#1208）。读的是访客同一条公开接口，所以只看得到已公开的精选。
// 找到：在外壳里写标题、描述、canonical、Open Graph、JSON-LD 和正文。不存在：外壳照发，404。读不到：原外壳，200。
import { applyQaDocument } from "../lib/qa-document.js";
import { isWeekDay, parseWeeklyPath, rescanListItem, rescanView, weeklyDocument, weeklyListDocument } from "../lib/weekly-picks.js";

const LOOKUP_MS = 3_000;
const BODY_MAX = 256 * 1024;

export { parseWeeklyPath };

async function lookup(path, load) {
  let timer;
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), LOOKUP_MS); });
    const res = await Promise.race([load(path), timeout]);
    if (!res) return { kind: "unknown" };
    if (res.status === 404) { await res.body?.cancel?.(); return { kind: "missing" }; }
    if (res.status !== 200) { await res.body?.cancel?.(); return { kind: "unknown" }; }
    const raw = await res.text();
    if (raw.length > BODY_MAX) return { kind: "unknown" };
    const items = JSON.parse(raw)?.items;
    return Array.isArray(items) ? { kind: "found", items } : { kind: "unknown" };
  } catch { return { kind: "unknown" }; }
  finally { clearTimeout(timer); }
}

/** `shell()` 返回 index.html 的响应；`origin` 是站点 https 源，可以为空。 */
export async function serveWeeklyPage(request, { load, shell, origin, noindex }) {
  const url = new URL(request.url);
  const target = parseWeeklyPath(url.pathname);
  const res = await shell();
  const notFound = () => new Response(res.body, { status: 404, headers: res.headers });
  if (!target || (target.kind === "week" && !isWeekDay(target.week))) return notFound();
  const found = await lookup(target.kind === "week" ? `/api/public/weekly-picks?week=${target.week}` : "/api/public/weekly-picks", load);
  const view = found.kind === "found" && target.kind === "week" ? rescanView(found.items[0]) : undefined;
  if (found.kind === "missing" || (found.kind === "found" && target.kind === "week" && (!view || view.week !== target.week))) return notFound();
  if (found.kind !== "found" || request.method !== "GET" || res.status !== 200) return res;
  const canonical = origin ? `${origin}${url.pathname}` : url.pathname;
  const doc = target.kind === "week" ? weeklyDocument(view, canonical, origin, noindex) : weeklyListDocument(found.items.map(rescanListItem).filter(Boolean), canonical, origin, noindex);
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  return new Response(applyQaDocument(await res.text(), doc), { status: res.status, headers });
}
