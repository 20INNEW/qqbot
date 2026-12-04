// The admin trend page's account and crawler counts (#796) answered in the Worker (#859). Same function and the same
// answers as the origin's GET /api/usage-stats (src/accounts/usage-stats.ts): counts only, no account id, email or QQ.
import { adminGate } from "./admin-auth.js";
import { json, sqlOf } from "./d1-batch.js";
import { parseUsageRange, usageStats } from "../../src/accounts/usage-stats.js";

export async function handleAdminUsage(request, env, now = Date.now) {
  const gate = await adminGate(request, env);
  if (gate instanceof Response) return gate;
  if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "method not allowed" });
  // Same parser as the origin (#1090). No query string keeps the 8-week / 7-day card.
  const range = parseUsageRange(new URL(request.url).searchParams);
  if (range && range.error) return json(400, { error: range.error });
  const sql = sqlOf(env);
  try {
    if (!sql) throw new Error("no database");
    return json(200, await usageStats(sql, now(), range));
  } catch (error) {
    console.error({ event: "usage_stats_failed", reason: String(error?.name || "Error") });
    return json(503, { error: "统计暂不可用", code: "USAGE_STATS_FAILED" });
  }
}
