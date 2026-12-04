// Task catalog for scheduler (#333, #1742). Only member-refresh remains here;
// content and retention jobs run in group-agent, daily/weekly reports run in reports.

/**
 * Group member identity refresh (#334). Runs in this Worker against D1.
 */
export const MEMBER_REFRESH = Object.freeze({ id: "member-refresh", cron: "25 * * * *" });

export const CRONS = Object.freeze([MEMBER_REFRESH.cron]);

/**
 * #849: production Worker runs member-refresh only when its console sets ALLOW_PRODUCTION=on.
 */
export function productionAllowed(env) {
  return env?.ENVIRONMENT === "production" && env?.ALLOW_PRODUCTION === "on";
}
