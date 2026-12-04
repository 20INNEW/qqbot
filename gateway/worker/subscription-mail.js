// Subscription mail (#1035): the switch, and the cron run that mails 每周一封夹夹周报 and 新版本公告 from D1.
// The rules live in src/accounts/subscription-mail.ts; this file only reads the Worker's bindings and variables.
//
// Variables (Worker settings, never in wrangler.jsonc: keep_vars keeps the console's value, so a rollback survives):
//   SUBSCRIPTION_MAIL   "1" turns sending on in production, "0" turns it off anywhere. Unset: on in staging
//                       (ENVIRONMENT=staging), off in production.
//   SUBSCRIPTION_MAIL_DAILY  optional whole number, the subscription mails per UTC day (default in MAIL_LIMITS)
//   SUBSCRIPTION_MAIL_WEEKLY_GRACE_DAYS  optional whole number, days after publishing a weekly report is still mailed (default 7)
//   ADMIN_EMAILS        staging only mails these addresses (its test accounts); unset or blank, staging mails nobody
// Also needed: DB, ACCOUNT_SECRET, MAIL_* (the login mail's provider), PUBLIC_SITE_URL, and ASSETS for the release.
import { sqlOf } from "./d1-batch.js";
import { mailProvider, siteUrl } from "./accounts.js";
import { reportZone } from "./public-day.js";
import { subscriptionMailOn } from "./mail-switch.js";

export { subscriptionMailOn };


/** On, and everything a mail needs is configured. The workspace shows the switches only then (and to subscribers). */
export function subscriptionMailReady(env) {
  return subscriptionMailOn(env) && !!env.DB && String(env.ACCOUNT_SECRET || "").length >= 32
    && !!mailProvider(env) && !!siteUrl(env.PUBLIC_SITE_URL);
}

// The newest release bundled with this deployment (dashboard-ui/release-notes.ts writes it next to index.html).
// Not a public path: serveStatic does not list it. Production builds only from `production`, so this is a released version.
export const RELEASE_ASSET = "/release-latest.json";

async function bundledRelease(env) {
  if (typeof env.ASSETS?.fetch !== "function") return null;
  const res = await env.ASSETS.fetch(new Request(`https://assets.invalid${RELEASE_ASSET}`));
  if (res.status !== 200) { await res.body?.cancel?.(); return null; }
  const r = await res.json().catch(() => null);
  const ok = r && typeof r.version === "string" && /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(r.version)
    && typeof r.name === "string" && typeof r.anchor === "string" && typeof r.body === "string" && typeof r.html === "string"
    && (r.date === undefined || (typeof r.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.date)));
  return ok ? { version: r.version, name: r.name, anchor: r.anchor, body: r.body, html: r.html, ...(r.date ? { date: r.date } : {}) } : null;
}

/** The newest weekly report a visitor can open, with the entries a visitor sees. Null while the site is closed. */
async function newestWeekly(env, sql) {
  const [{ publicEnabled, workspaceProjection }, { visibleEntries }, { projectionRevision }] = await Promise.all([
    import("./public-projection-route.js"), import("./public-entries-route.js"), import("./projection-cache.js"),
  ]);
  if (!(await publicEnabled(env))) return null;
  const { weekly } = await workspaceProjection(sql);
  if (!weekly || typeof weekly.id !== "string" || typeof weekly.from !== "string" || typeof weekly.to !== "string") return null;
  const [publishedAt, previousTo] = await Promise.all([publishedAtOf(sql, weekly.id), previousWeeklyTo(sql, weekly.id)]);
  return {
    report: { id: weekly.id, from: weekly.from, to: weekly.to }, entries: await visibleEntries(sql, await projectionRevision(sql)),
    ...(publishedAt ? { publishedAt } : {}), ...(previousTo ? { previousTo } : {}),
  };
}

// When the cloud run published the report (#1250). Reports the bot made earlier have no run row: no publish time.
async function publishedAtOf(sql, id) {
  try {
    const row = await sql.prepare("SELECT updated_at FROM cloud_report_runs WHERE kind = 'weekly' AND published = 1 AND report_id = ?").bind(id).first();
    return typeof row?.updated_at === "string" ? row.updated_at : undefined;
  } catch { return undefined; }
}

async function previousWeeklyTo(sql, id) {
  const row = await sql.prepare("SELECT date FROM public_reports WHERE kind = 'weekly' AND id != ? ORDER BY date DESC LIMIT 1").bind(id).first();
  return typeof row?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? row.date : undefined;
}

function dailyMax(env) {
  const n = Number(env.SUBSCRIPTION_MAIL_DAILY);
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function graceDays(env) {
  const n = Number(env.SUBSCRIPTION_MAIL_WEEKLY_GRACE_DAYS);
  return env.SUBSCRIPTION_MAIL_WEEKLY_GRACE_DAYS !== undefined && String(env.SUBSCRIPTION_MAIL_WEEKLY_GRACE_DAYS).trim() !== "" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

/** One cron run. Returns what happened (counts only), or a reason it did nothing. `deps` replaces fetch, clock and pause in tests. */
export async function runScheduledMail(env, deps = {}) {
  if (!subscriptionMailOn(env)) return { status: "off" };
  if (!subscriptionMailReady(env)) return { status: "unconfigured" };
  const sql = sqlOf(env);
  const staging = env.ENVIRONMENT === "staging";
  const [{ runSubscriptionMail }, { sendMail }, { isAdminEmail }] = await Promise.all([
    import("../../src/accounts/subscription-mail.js"), import("../../src/accounts/mailer.js"), import("../../src/accounts/auth-api.js"),
  ]);
  const { provider, config } = mailProvider(env);
  const daily = dailyMax(env);
  const result = await runSubscriptionMail({
    sql,
    send: (message) => sendMail(provider, config, message, deps.fetch ?? fetch),
    secret: env.ACCOUNT_SECRET,
    site: siteUrl(env.PUBLIC_SITE_URL),
    staging,
    // Staging builds from main and may hold a version not released yet: only its test accounts get mail.
    ...(staging ? { allow: (email) => isAdminEmail(email, env.ADMIN_EMAILS) } : {}),
    weekly: () => newestWeekly(env, sql),
    release: () => bundledRelease(env),
    zone: reportZone(env),
    ...(graceDays(env) !== undefined ? { weeklyGraceDays: graceDays(env) } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.pause ? { pause: deps.pause } : {}),
    ...(daily !== undefined || deps.limits ? { limits: { ...(daily !== undefined ? { dailyMax: daily } : {}), ...deps.limits } } : {}),
  });
  return { status: "ran", ...result };
}

// Alerts repeat while the condition holds. Log each distinct set once per hour per isolate (no clock-minute window, which
// missed cron runs landing late in the hour, #1253); a recycled isolate may log again, it never skips.
const loggedAlerts = new Map();
export function alertsToLog(alerts, nowMs = Date.now()) {
  if (!alerts.length) { loggedAlerts.clear(); return false; }
  const key = JSON.stringify(alerts), hour = Math.floor(nowMs / 3600_000);
  if (loggedAlerts.get(key) === hour) return false;
  loggedAlerts.clear();
  loggedAlerts.set(key, hour);
  return true;
}

/** The Worker's scheduled handler. Logs counts and issue ids only, never an address. */
export async function scheduledMail(env) {
  try {
    const r = await runScheduledMail(env);
    if (r.status === "ran" && (r.opened.length || r.sent || r.failed || r.done.length || r.stopped)) {
      console.log({ event: "subscription_mail", opened: r.opened, sent: r.sent, failed: r.failed, withheld: r.withheld, done: r.done, stopped: r.stopped });
    }
    if (r.status === "ran" && alertsToLog(r.alerts)) console.error({ event: "subscription_mail_alert", alerts: r.alerts });
    if (r.status === "unconfigured") console.error({ event: "subscription_mail_unconfigured" });
  } catch (error) {
    console.error({ event: "subscription_mail_failed", reason: String(error?.name || "Error") });
  }
}
