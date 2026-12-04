// Route group `link-digests` (#1333): the digest page of a link the bot read, and the member's search over them.
//   GET /digest/<24 hex>                  the page (HTML). Visitors get 401 with a login hint and no content. Any signed-in account
//                                         gets the title, summary and points (#1650), or 404 when the digest is gone or expired.
//                                         Questions and the ask count are passed only when canReadGroupAsks is true; every other
//                                         signed-in reader gets both as undefined, and the page says the questions stay with this group.
//                                         Counts one view per page load.
//   GET /api/workspace/link-digests?q=    (title and summary only, own groups only, 20 a minute per account, counted in D1) {items:[{key, title, host, summary, fetchedAt}]} for a signed-in account, 401 otherwise.
// Search is unchanged (#1333 privacy follow-up): only a live member who has spoken in the digest's group finds that group's rows,
// and the address is not matched. Each group has its own cache, so a row belongs to one group. The digest holds no account or group number
// (src/link-digest/store.ts). Off with the accounts: without ACCOUNTS_AT_EDGE every path is 404.
import { json, sqlOf } from "./d1-batch.js";
import { sessionViewer } from "./accounts.js";
import { LINK_DIGEST_KEY } from "../../src/link-digest/normalize.js";
import { LinkDigestStore, publicSnippet } from "../../src/link-digest/store.js";
import { renderDigestPage, renderLoginRequired, renderMissing } from "../../src/link-digest/page.js";

/**
 * May this viewer read the questions asked in `groupId`? A live member (bound QQ still in the group) who has spoken in that
 * group. There is no per-group membership table; the group's own message log is the record of who belongs to it.
 */
export async function canReadGroupAsks(sql, viewer, groupId) {
  if (viewer.tier !== "member" || !viewer.qqId || !/^[1-9]\d{4,18}$/.test(String(groupId))) return false;
  const row = await sql.prepare("SELECT 1 AS ok FROM group_messages WHERE group_id = ? AND user_id = ? AND role = 'user' LIMIT 1").bind(Number(groupId), viewer.qqId).first();
  return !!row;
}

export const DIGEST_PAGE = /^\/digest\/([0-9a-f]{24})$/;
const HEADERS = { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" };
const html = (status, body, head) => new Response(head ? null : body, { status, headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" } });
// Search brake: at most SEARCH_MAX a minute per account, counted in D1 (store.allowSearch); this in-isolate map is only the fallback when D1 fails.
const SEARCH_WINDOW_MS = 60_000, SEARCH_MAX = 20, SEARCH_CAP = 5_000, SEARCH_GROUPS = 20;
const searchHits = new Map();
export function allowSearch(userId, now) {
  let row = searchHits.get(userId);
  if (!row || now - row.start >= SEARCH_WINDOW_MS) {
    if (searchHits.size >= SEARCH_CAP) for (const [id, old] of searchHits) if (now - old.start >= SEARCH_WINDOW_MS) searchHits.delete(id);
    if (!searchHits.has(userId) && searchHits.size >= SEARCH_CAP) return false;
    row = { start: now, count: 0 };
    searchHits.set(userId, row);
  }
  row.count += 1;
  return row.count <= SEARCH_MAX;
}
/** Tests only. */
export function clearSearchHits() { searchHits.clear(); }
const REPORT_ZONE_OFFSET_MS = 8 * 3_600_000;

export async function handleLinkDigests(request, env, deps = {}) {
  const url = new URL(request.url);
  const page = DIGEST_PAGE.exec(url.pathname);
  const isPage = !!page;
  const reply = (status, message) => isPage ? html(status, renderLoginRequired(), request.method === "HEAD") : json(status, { error: message });
  if (!["GET", "HEAD"].includes(request.method)) return json(405, { error: "method not allowed" });
  const sql = sqlOf(env);
  if (!sql) return json(503, { error: "解读页暂时不可用" });
  try {
    const viewer = await sessionViewer(request, env, deps);
    if (!viewer) return json(503, { error: "解读页暂时不可用" });
    if (viewer.tier === "visitor" || !viewer.userId) return reply(401, "请先登录");
    const now = deps.now ?? Date.now;
    const store = new LinkDigestStore(sql, now);
    if (!isPage) {
      // The count lives in D1 so every isolate shares it; the in-isolate brake is the fallback when D1 cannot count (#1566).
      let allowed;
      try { allowed = await store.allowSearch(viewer.userId, SEARCH_MAX); } catch { allowed = allowSearch(viewer.userId, now()); }
      if (!allowed) return json(429, { error: "搜索太频繁，请稍后再试" }, { "Retry-After": "60" });
      // Only the digests of groups this reader belongs to (an email-tier account belongs to none). The address is not searched.
      const groups = viewer.tier === "member" && viewer.qqId ? await store.groupsForReader(Number(viewer.qqId), SEARCH_GROUPS) : [];
      const items = await store.search(groups, url.searchParams.get("q") ?? "", 20);
      return json(200, { items: items.map((d) => ({ key: d.key, title: publicSnippet(d.title, 200) || d.host, host: d.host, summary: publicSnippet(d.summary, 600), fetchedAt: d.fetchedAt })) });
    }
    const key = page[1];
    const digest = LINK_DIGEST_KEY.test(key) ? await store.get(key) : undefined;
    // Gone or expired is 404 for every signed-in account. A live key is readable; questions stay with the group (#1650).
    if (!digest || digest.expiresAt <= now()) return html(404, renderMissing(), request.method === "HEAD");
    const seesAsks = await canReadGroupAsks(sql, viewer, digest.groupId);
    if (request.method === "GET") {
      await store.recordView(key, new Date(now() + REPORT_ZONE_OFFSET_MS).toISOString().slice(0, 10)).catch(() => {});
    }
    return html(200, renderDigestPage(
      digest,
      seesAsks ? await store.questions(key) : undefined,
      seesAsks ? await store.askCount(key) : undefined,
    ), request.method === "HEAD");
  } catch (error) {
    console.error({ event: "link_digest_failed", reason: String(error?.name || "Error") });
    return json(503, { error: "解读页暂时不可用" });
  }
}
