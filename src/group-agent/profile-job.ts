/**
 * #1157: the group Worker's hourly Cron for member profiles (src/profiles/extract.ts). Off unless MEMBER_PROFILES=on;
 * then every group on CLOUD_GROUPS whose switch is on (no row is on), then the web lane: web-only accounts' web
 * conversations into their `web:` profile (#1168; the same D1 holds agent_thread_turns). The model is the cheap tier: the default
 * setting's DeepSeek V4.1 Flash part, like topic classification (review-job.ts reviewModel with `classifier`).
 * Logs counts only.
 */
import { d1Sql } from "../db/sql.js";
import { profilesOn } from "../profiles/facts.js";
import { runProfileExtraction, type ExtractResult } from "../profiles/extract.js";
import type { ContentJobEnv } from "./content-jobs.js";
import { groupList } from "./ingest.js";
import { reviewModel } from "./review-job.js";

/** Hourly at minute 37: away from the minute-5/10 triggers and the minute-7 daily stats. Staging and production list it. */
export const PROFILE_CRON = "37 * * * *";

export interface ProfileJobEnv extends ContentJobEnv {
  /** "on": extract, inject and serve the owner's routes (src/profiles/facts.ts profilesOn). */
  MEMBER_PROFILES?: string;
}

type Log = (event: string, data: Record<string, unknown>) => void;
const defaultLog: Log = (event, data) => console.log(JSON.stringify({ event, ...data }));

/** One scheduled run. Throws nothing: the next hour continues from the watermarks. */
export async function runProfileJob(env: ProfileJobEnv, log: Log = defaultLog): Promise<ExtractResult | undefined> {
  if (!profilesOn(env)) return undefined;
  if (!env.DB) { log("member_profiles_unavailable", { db: false }); return undefined; }
  try {
    const model = reviewModel(env, log, { classifier: true, kind: "profile" });
    const result = await runProfileExtraction({ sql: d1Sql(env.DB), groups: groupList(env.CLOUD_GROUPS), generate: model.generate, log });
    log("member_profiles", { ...result });
    return result;
  } catch (error) {
    log("member_profiles_failed", { reason: error instanceof Error ? error.name : "error" });
    return undefined;
  }
}
