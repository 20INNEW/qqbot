/**
 * #334 第 6 项: the report steps of one cloud group, for the staging report Workflow (qqbot-reports-staging) when its
 * REPORT_STEPS is "cloud". The Workflow reaches this Worker only through its GROUP_REPORTS service binding: this Worker
 * has no workers.dev URL, preview URL or route (group-agent/wrangler.jsonc), so POST /reports/step has no public address.
 * The steps are src/dashboard/cloud-reports.ts. Off unless CLOUD_REPORTS is "publish" or "send" and CLOUD_REPORT_GROUP
 * is one of the content groups (CLOUD_GROUPS ∩ DASHBOARD_GROUPS).
 */
import { d1Sql } from "../db/sql.js";
import { runCloudReportStep, type ActResult, type CloudReportOptions, type ReportBucket } from "../dashboard/cloud-reports.js";
import { reportSite } from "./site.js";
import { parseStepRequest, stepResponse } from "../../reports/lib/contract.js";
import { contentGroups, type ContentJobEnv } from "./content-jobs.js";
import { reviewModel, validZone } from "./review-job.js";
import type { RouterNamespace } from "./deliver.js";

export interface ReportStepEnv extends ContentJobEnv {
  /** "publish": generate, review and publish to the site, never post to QQ. "send": also post to the group. Else off. */
  CLOUD_REPORTS?: string;
  /** The one cloud group whose report this Worker builds and posts (the bot's config.groups[0]). */
  CLOUD_REPORT_GROUP?: string;
  /** The public site's bare https origin for report links (the bot's dashboard.publicSiteUrl). Unset: no links. */
  REPORT_SITE_URL?: string;
  /** HH:mm on the report calendar, the day after the window (the bot's dashboard.reportSchedule.sendAt). Default 08:30. */
  REPORT_SEND_AT?: string;
}

type Log = (event: string, data: Record<string, unknown>) => void;
const defaultLog: Log = (event, data) => console.log(JSON.stringify({ event, ...data }));
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export type CloudReportMode = "off" | "publish" | "send";
export function cloudReportMode(env: ReportStepEnv): CloudReportMode {
  const value = (env.CLOUD_REPORTS ?? "").trim().toLowerCase();
  return value === "publish" || value === "send" ? value : "off";
}

/** The report group when it is a content group, else undefined. */
export function cloudReportGroup(env: ReportStepEnv): number | undefined {
  const raw = (env.CLOUD_REPORT_GROUP ?? "").trim();
  if (!/^[1-9][0-9]{0,18}$/.test(raw)) return undefined;
  const group = Number(raw);
  return contentGroups(env).includes(group) ? group : undefined;
}

export { reportSite } from "./site.js";

const sendAtOf = (raw: string | undefined) => raw && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(raw) ? raw : "08:30";

/** One QQ text message through the routing object's /act. The router only sends to CLOUD_GROUPS. */
export function routerGroupSend(ns: RouterNamespace) {
  return async (groupId: number, text: string): Promise<ActResult> => {
    const router = ns.get(ns.idFromName("main"));
    let res: Response;
    try {
      res = await router.fetch(new Request("https://router/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "send_group_msg", params: { group_id: groupId, message: [{ type: "text", data: { text } }] } }),
      }));
    } catch { return { code: "UNKNOWN" }; }
    try {
      const body = await res.json() as { code?: unknown; data?: { message_id?: unknown } };
      const code = typeof body?.code === "string" ? body.code : "UNKNOWN";
      const id = body?.data?.message_id;
      return { code, ...(id !== undefined && id !== null && /^-?[0-9]{1,20}$/.test(String(id)) ? { messageId: String(id) } : {}) };
    } catch { return { code: "UNKNOWN" }; }
  };
}

/** The step options from the Worker's settings, or why the steps are off. */
export function reportOptions(env: ReportStepEnv, log: Log = defaultLog): CloudReportOptions | { off: string } {
  const mode = cloudReportMode(env);
  if (mode === "off") return { off: "cloud_reports_off" };
  const group = cloudReportGroup(env);
  if (group === undefined) return { off: "cloud_report_group_invalid" };
  if (!env.DB || !env.SESSION_BUCKET) return { off: "cloud_reports_unbound" };
  if (mode === "send" && !env.ROUTER) return { off: "cloud_reports_unbound" };
  return {
    sql: d1Sql(env.DB),
    bucket: env.SESSION_BUCKET as unknown as ReportBucket,
    group,
    zone: validZone(env.REPORT_TIME_ZONE),
    site: reportSite(env.REPORT_SITE_URL?.trim()),
    model: reviewModel(env, log, { kind: "report" }),
    mode,
    ...(mode === "send" && env.ROUTER ? { send: routerGroupSend(env.ROUTER) } : {}),
    sendAt: sendAtOf(env.REPORT_SEND_AT?.trim()),
    log: (event, data) => log(event, data),
  };
}

/** POST /reports/step: one step of the Workflow's contract (reports/lib/contract.js), status fields only. */
export async function handleReportStep(request: Request, env: ReportStepEnv, log: Log = defaultLog): Promise<Response> {
  if (request.method !== "POST") return json(404, { error: "not_found" });
  const text = await request.text();
  if (text.length > 4096) return json(400, { error: "invalid_window" });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return json(400, { error: "invalid_window" }); }
  const parsed = parseStepRequest(body);
  if (!parsed) return json(400, { error: "invalid_window" });
  const options = reportOptions(env, log);
  if ("off" in options) {
    log("cloud_report_step_off", { step: parsed.step, reason: options.off });
    return json(200, stepResponse({ disposition: "stop", runStatus: "disabled", reason: options.off }));
  }
  try {
    const outcome = await runCloudReportStep(parsed.step, parsed.kind, parsed.from, parsed.to, options);
    const response = stepResponse(outcome);
    return response ? json(200, response) : json(500, { error: "pipeline_failed" });
  } catch (error) {
    log("cloud_report_step_failed", { step: parsed.step, reason: error instanceof Error ? error.name : "error" });
    return json(500, { error: "pipeline_failed" });
  }
}
