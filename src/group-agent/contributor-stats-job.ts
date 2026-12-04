/**
 * #1775: Group Worker Cron that recomputes `contributor_stats` and `kv_state(contributors/thresholds)` from D1
 * every 6 hours (minute 12 UTC), replacing the retired Mac mini `level-job` + `edge-copy` pipeline (#1749).
 * Enabled by default in staging and production; set `CONTRIBUTOR_STATS=off` to disable.
 * Logs counts only — never logs QQ IDs, labels, or message content.
 */
import { d1Sql, type D1Like } from "../db/sql.js";
import { runCloudContributorStats, type CloudContributorStatsResult } from "../contributors/cloud-stats.js";
import { validZone } from "./review-job.js";

/** Every 6 hours at minute 12: matches the original 6h cadence and avoids all other group-agent minute slots. */
export const CONTRIBUTOR_STATS_CRON = "12 */6 * * *";

export interface ContributorStatsJobEnv {
  DB?: D1Like;
  DASHBOARD_PSEUDONYM_SECRET?: string;
  REPORT_TIME_ZONE?: string;
  /** Rollback switch: set to "off" / "0" / "false" in console to pause recomputation. Default on. */
  CONTRIBUTOR_STATS?: string;
}

const OFF = /^(0|false|off|no)$/i;
export const contributorStatsOn = (env: { CONTRIBUTOR_STATS?: string }): boolean => !OFF.test((env.CONTRIBUTOR_STATS ?? "").trim());

type Log = (event: string, data: Record<string, unknown>) => void;
const defaultLog: Log = (event, data) => console.log(JSON.stringify({ event, ...data }));

/** One scheduled run. Never throws; logs counts only. */
export async function runContributorStatsJob(
  env: ContributorStatsJobEnv,
  log: Log = defaultLog,
  now?: Date,
): Promise<CloudContributorStatsResult | undefined> {
  if (!contributorStatsOn(env)) return undefined;
  if (!env.DB) {
    log("contributor_stats_unavailable", { db: false });
    return undefined;
  }
  try {
    const result = await runCloudContributorStats({
      sql: d1Sql(env.DB),
      pseudonymSecret: env.DASHBOARD_PSEUDONYM_SECRET,
      zone: validZone(env.REPORT_TIME_ZONE),
      ...(now ? { now } : {}),
    });
    log("contributor_stats", { ...result });
    return result;
  } catch (error) {
    log("contributor_stats_failed", { reason: error instanceof Error ? error.name : "Error" });
    return undefined;
  }
}
