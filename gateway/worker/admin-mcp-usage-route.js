// 后台 MCP 卡片的只读接口（#1541）。只读 D1 的 mcp_usage_daily，同 admin-analytics 组的管理员闸门。
import { adminGate } from "./admin-auth.js";
import { json, sqlOf } from "./d1-batch.js";
import { readMcpUsage } from "../../src/mcp/usage-stats.js";

export async function handleAdminMcpUsage(request, env, now = Date.now) {
  const gate = await adminGate(request, env);
  if (gate instanceof Response) return gate;
  if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "method not allowed" });
  const sql = sqlOf(env);
  try {
    if (!sql) throw new Error("no database");
    return json(200, await readMcpUsage(sql, now()));
  } catch (error) {
    const missing = /no such table/i.test(String(error?.message || ""));
    console.error({ event: "mcp_usage_read_failed", reason: String(error?.name || "Error") });
    return json(503, missing
      ? { error: "MCP 用量表还没建", code: "MCP_USAGE_MISSING" }
      : { error: "MCP 用量暂不可用", code: "MCP_USAGE_FAILED" });
  }
}
