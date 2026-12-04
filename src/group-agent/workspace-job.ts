/**
 * #334 第 7 项: the group Worker's Cron for the cloud groups' part of each bound member's "我的问答" object
 * (src/accounts/cloud-workspace.ts). Every five minutes, like the origin's sync (#735). Off unless CLOUD_CONTENT names
 * `workspace`. No model call. Groups are contentGroups (CLOUD_GROUPS ∩ DASHBOARD_GROUPS).
 */
import { d1Sql } from "../db/sql.js";
import { runCloudWorkspace, type CloudWorkspaceResult, type WorkspaceBucket } from "../accounts/cloud-workspace.js";
import { contentGroups, type ContentJobEnv } from "./content-jobs.js";
import { contentNames } from "./review-job.js";

export const WORKSPACE_CRON = "*/5 * * * *";

/** One scheduled run. Logs counts and codes only. Throws nothing: the next trigger retries. */
export async function runWorkspaceJob(env: ContentJobEnv, log: (event: string, data: Record<string, unknown>) => void = (event, data) => console.log(JSON.stringify({ event, ...data }))): Promise<CloudWorkspaceResult | undefined> {
  if (!contentNames(env).has("workspace")) return undefined;
  if (!env.DB || !env.SESSION_BUCKET) { log("cloud_workspace_unavailable", { db: !!env.DB, bucket: !!env.SESSION_BUCKET }); return undefined; }
  try {
    const result = await runCloudWorkspace({ sql: d1Sql(env.DB), bucket: env.SESSION_BUCKET as unknown as WorkspaceBucket, groups: contentGroups(env), log });
    if (result.status !== "built") log("cloud_workspace", { status: result.status });
    return result;
  } catch (error) {
    log("cloud_workspace_failed", { reason: error instanceof Error ? error.name : "error" });
    return undefined;
  }
}
