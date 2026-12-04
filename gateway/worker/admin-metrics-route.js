// GET /api/admin/metrics. Auth, dates and the envelope are #1087 (src/admin-metrics).
// qa, group, model and health stay in that registry. content and ops (#1089) are added
// beside it; a repeated key keeps the registry entry. users (#1088) is a registry line and
// needs the account store plus the visitor cap.
import { adminGate } from "./admin-auth.js";
import { json, sqlOf } from "./d1-batch.js";
import { SECTIONS, parseMetricQuery } from "../../src/admin-metrics/index.js";
import { edgeLimits } from "../../src/web-agent/edge-quota.js";
import { readContentMetrics } from "./admin-metrics-content.js";
import { readOpsMetrics } from "./admin-metrics-ops.js";

function contentRange(range) {
  return {
    from: range.from, to: range.to,
    previousFrom: range.previousFrom, previousTo: range.previousTo,
    start: range.current.start, end: range.current.end,
    previousStart: range.previous.start, previousEnd: range.previous.end,
  };
}

const contentOps = {
  content: { id: "content", load: (sql, range) => readContentMetrics(sql, contentRange(range)) },
  ops: { id: "ops", load: (sql, range) => readOpsMetrics(sql, contentRange(range)) },
};

const METRIC_SECTIONS = { ...contentOps, ...SECTIONS };

export async function handleAdminMetrics(request, env, now = Date.now) {
  const gate = await adminGate(request, env);
  if (gate instanceof Response) return gate;
  if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "method not allowed" });
  const parsed = parseMetricQuery(new URL(request.url).searchParams, now());
  if (!parsed.ok) return json(400, { error: parsed.error });
  const section = Object.hasOwn(METRIC_SECTIONS, parsed.section) ? METRIC_SECTIONS[parsed.section] : undefined;
  if (!section) return json(400, { error: "未知的 section" });
  const sql = sqlOf(env);
  if (!sql) return json(503, { error: "统计暂不可用", code: "ADMIN_METRICS_FAILED" });
  try {
    const body = await section.load(sql, parsed.range, { guestDaily: edgeLimits(env).guestDaily });
    return json(200, {
      section: section.id,
      zone: parsed.range.zone,
      from: parsed.range.from,
      to: parsed.range.to,
      previous: { from: parsed.range.previousFrom, to: parsed.range.previousTo },
      asOf: new Date(parsed.range.now).toISOString(),
      ...body,
    });
  } catch (error) {
    console.error({ event: "admin_metrics_failed", section: parsed.section, reason: String(error?.name || "Error") });
    return json(503, { error: "统计暂不可用", code: "ADMIN_METRICS_FAILED" });
  }
}
