// 触发窗口和实例 ID（#332）。Cron 用 UTC；报告日历是北京时间，中国全年 UTC+8。
import { instanceId, reportsActive } from "./machine.js";
import { parseTrigger, sameSecret } from "./contract.js";

export const DAILY_CRON = "10 16 * * *";
// event.cron 是配置里的原字符串，和 wrangler.jsonc 逐字一致。Cloudflare 的星期没有 0（#810）。
export const WEEKLY_CRON = "20 16 * * SUN";
const DAY = 86_400_000;

export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}
export function shanghaiDay(ms) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date(ms));
}
export function weekdayOf(date) {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

/** 由 Cron 的触发时刻算出要跑的窗口。对不上的 cron 返回 null，不创建实例。 */
export function windowForCron(cron, scheduledTime) {
  const today = shanghaiDay(scheduledTime);
  if (cron === DAILY_CRON) {
    const day = addDays(today, -1);
    return { kind: "daily", from: day, to: day };
  }
  if (cron === WEEKLY_CRON) {
    if (weekdayOf(today) !== 1) return null;
    return { kind: "weekly", from: addDays(today, -7), to: addDays(today, -1) };
  }
  return null;
}

export function isAlreadyExists(error) {
  const message = String(error?.message || "");
  return error?.code === "instance_already_exists" || /already exists/i.test(message);
}

/** 同一个窗口只创建一次。实例 ID 已存在时返回 created: false，不重新跑。 */
export async function startReportInstance(workflow, params) {
  const id = instanceId(params.kind, params.from, params.to);
  const payload = { kind: params.kind, from: params.from, to: params.to };
  try {
    await workflow.create({ id, params: payload });
    return { id, created: true };
  } catch (error) {
    if (isAlreadyExists(error)) return { id, created: false };
    throw error;
  }
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function readJson(request) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > 4096) return undefined;
  const text = await request.text();
  if (text.length > 4096) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

/** 周一的知识缺口周榜（#1201）：请求群 Worker 汇总上一周。只有窗口字段出去、只有状态码回来；失败只记日志，不影响周报。 */
export async function runKnowledgeGap(env, window, log = console.log) {
  if (!env.GROUP_REPORTS || typeof env.GROUP_REPORTS.fetch !== "function") return { ran: false, reason: "not_configured" };
  try {
    const response = await env.GROUP_REPORTS.fetch("https://group-agent/knowledge-gaps/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: window.from, to: window.to }),
      signal: AbortSignal.timeout(5 * 60_000),
    });
    if (!response?.ok) throw new Error(`status ${Number(response?.status) || 0}`);
    const body = await response.json();
    const status = typeof body?.status === "string" && /^[a-z_]+$/.test(body.status) ? body.status : "unknown";
    return { ran: status === "ok", reason: status };
  } catch (error) {
    log(JSON.stringify({ event: "knowledge_gap_request_failed", reason: error?.name === "TimeoutError" ? "timeout" : "request" }));
    return { ran: false, reason: "failed" };
  }
}

async function authorized(request, env) {
  if (!env.REPORTS_STEP_KEY) return json(503, { error: "not_configured" });
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ") || !(await sameSecret(header.slice(7), env.REPORTS_STEP_KEY))) return json(401, { error: "unauthorized" });
  return null;
}

/** 手动触发。只在 staging 或放行了的生产（#849）、只接受窗口字段。不在这里发送。POST /knowledge-gaps 手动汇总一周（#1201）。 */
export async function handleFetch(request, env) {
  if (!reportsActive(env)) return json(404, { error: "not_found" });
  const url = new URL(request.url);
  if (request.method !== "POST" || (url.pathname !== "/trigger" && url.pathname !== "/knowledge-gaps")) return json(404, { error: "not_found" });
  const denied = await authorized(request, env);
  if (denied) return denied;
  const parsed = parseTrigger(await readJson(request));
  if (!parsed) return json(400, { error: "invalid_window" });
  if (url.pathname === "/knowledge-gaps") {
    if (parsed.kind !== "weekly") return json(400, { error: "invalid_window" });
    return json(200, await runKnowledgeGap(env, parsed));
  }
  if (!env.REPORT_WORKFLOW) return json(503, { error: "not_configured" });
  return json(200, await startReportInstance(env.REPORT_WORKFLOW, parsed));
}

/** Cron 入口。不是 staging、也不是放行了的生产（#849），或对不上的时刻，不创建实例。 */
export async function handleScheduled(event, env) {
  if (!reportsActive(env)) return { created: false, reason: "not_staging" };
  const window = windowForCron(event?.cron, event?.scheduledTime);
  if (!window) return { created: false, reason: "no_window" };
  if (!env.REPORT_WORKFLOW) return { created: false, reason: "not_configured" };
  return startReportInstance(env.REPORT_WORKFLOW, window);
}

/** 周一 Cron 同时汇总知识缺口周榜（#1201）。和周报实例互不依赖：周报失败不影响它，它失败也不影响周报。 */
export async function handleScheduledKnowledgeGap(event, env) {
  if (!reportsActive(env)) return { ran: false, reason: "not_staging" };
  const window = windowForCron(event?.cron, event?.scheduledTime);
  if (!window || window.kind !== "weekly") return { ran: false, reason: "no_window" };
  return runKnowledgeGap(env, window);
}
