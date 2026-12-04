// Admin trend page's nightly site snapshot (#1092). Reads D1 only. Same admin gate as the other dashboard groups.
import { adminGate } from "./admin-auth.js";
import { json, sqlOf } from "./d1-batch.js";
import { SnapshotQueryError, readAnalyticsSnapshots } from "../../src/analytics/snapshot.js";

export async function handleAdminAnalytics(request, env, now = Date.now) {
  const gate = await adminGate(request, env);
  if (gate instanceof Response) return gate;
  if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "method not allowed" });
  const sql = sqlOf(env);
  try {
    if (!sql) throw new Error("no database");
    return json(200, await readAnalyticsSnapshots(sql, new URL(request.url).searchParams, now()));
  } catch (error) {
    if (error instanceof SnapshotQueryError) return json(error.status, { error: error.message });
    const missing = /no such table/i.test(String(error?.message || ""));
    console.error({ event: "analytics_snapshot_failed", reason: String(error?.name || "Error") });
    return json(503, missing
      ? { error: "快照还没建表", code: "ANALYTICS_SNAPSHOT_MISSING" }
      : { error: "快照暂不可用", code: "ANALYTICS_SNAPSHOT_FAILED" });
  }
}
