// Admin 数据页「知识缺口」(#1202): GET the top 20 topics of a week (knowledge_gap_weekly), POST a status or suggested fill (knowledge_gap_status). D1 only; the rows
// are written by the weekly job and carry no raw question text. Same admin gate as the other admin groups.
import { adminGate } from "./admin-auth.js";
import { json, readJson, sqlOf } from "./d1-batch.js";
import { GapQueryError, parseGapFilters, parseGapUpdate, readKnowledgeGaps, updateKnowledgeGap } from "../../src/knowledge-gaps.js";

export async function handleAdminKnowledgeGaps(request, env, now = Date.now) {
  const gate = await adminGate(request, env);
  if (gate instanceof Response) return gate;
  const sql = sqlOf(env);
  try {
    if (!sql) throw new Error("no database");
    if (request.method === "POST") {
      const update = parseGapUpdate(await readJson(request, 1024));
      if (!(await updateKnowledgeGap(sql, update, new Date(now()).toISOString()))) return json(404, { error: "找不到这条缺口" });
      console.log({ event: "knowledge_gap_update", status: update.status ?? null, suggestion: update.suggestion ?? null });
      return json(200, await readKnowledgeGaps(sql, { week: update.week, kind: null, status: null }, now()));
    }
    return json(200, await readKnowledgeGaps(sql, parseGapFilters(new URL(request.url).searchParams), now()));
  } catch (error) {
    if (error instanceof GapQueryError) return json(error.status, { error: error.message });
    const missing = /no such table/i.test(String(error?.message || ""));
    console.error({ event: "knowledge_gap_failed", reason: String(error?.name || "Error") });
    return json(503, missing
      ? { error: "知识缺口还没建表", code: "KNOWLEDGE_GAPS_MISSING" }
      : { error: "知识缺口暂不可用", code: "KNOWLEDGE_GAPS_FAILED" });
  }
}
