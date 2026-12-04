// Public interview reads from D1 (#540), when the public-forms route group is on (route-table.js). Entry links come from published
// rows already in D1; if that read fails, the interviews still answer and the links are empty.
import { d1Sql } from "../../src/db/sql.js";
import { publicInterviews, publishedEntriesForInterviews } from "../../src/forms/interview-db.js";
import { presentInterviews } from "../../src/forms/public-interviews.js";
import { rememberInterviewCatalog } from "../lib/interview-catalog.js";

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

export async function handlePublicInterviews(request, env) {
  if (!env.DB) return json(503, { error: "面经暂时不可用" });
  const params = new URL(request.url).searchParams;
  try {
    const sql = d1Sql(env.DB);
    const items = await publicInterviews(sql);
    // 未过滤的篇数。同一次 search 已经读过这份列表时，零结果不必再打 page=1。
    rememberInterviewCatalog(items.length === 0);
    let entries = [];
    try { entries = await publishedEntriesForInterviews(sql); } catch { entries = []; }
    const answered = presentInterviews(params, items, () => entries);
    return json(answered.status, answered.body);
  } catch {
    return json(503, { error: "面经暂时不可用" });
  }
}
