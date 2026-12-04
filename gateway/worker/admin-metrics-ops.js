// #1089: report windows and subscription mail. Counts and rates only. No window key, group id,
// report id, account id or address. A period filter searches an index (test/admin-metrics-content.ts).

import { rateDelta, successRate } from "./admin-metrics-period.js";

const DELIVERY_STATES = ["sending", "sent", "failed", "unknown"];
const MAIL_KINDS = ["weekly", "release"];
const MAIL_STATUSES = ["sending", "sent", "failed"];

export const RUNS_SQL = `SELECT status, COALESCE(reason, '') AS reason, SUM(published) AS published, COUNT(*) AS n
FROM cloud_report_runs WHERE from_day >= ? AND from_day <= ? GROUP BY status, reason`;
export const DELIVERY_SQL = "SELECT delivery_state AS state, COUNT(*) AS n FROM cloud_report_runs WHERE delivery_updated_at IS NOT NULL AND delivery_updated_at >= ? AND delivery_updated_at < ? GROUP BY delivery_state";
export const MAIL_ENABLED_SQL = "SELECT kind, COUNT(*) AS n FROM mail_subscriptions WHERE enabled = 1 GROUP BY kind";
export const MAIL_CHANGED_SQL = "SELECT COUNT(*) AS n FROM mail_subscriptions WHERE updated_at >= ? AND updated_at < ?";
export const MAIL_DELIVERY_SQL = "SELECT status, COUNT(*) AS n FROM mail_deliveries WHERE at >= ? AND at < ? GROUP BY status";

function tally(rows, key, names) {
  const out = Object.fromEntries(names.map((name) => [name, 0]));
  for (const row of rows) if (Object.prototype.hasOwnProperty.call(out, row[key])) out[row[key]] = Number(row.n);
  return out;
}

function runsOf(rows) {
  const byStatus = {};
  const byReason = {};
  let total = 0;
  let published = 0;
  for (const row of rows) {
    const n = Number(row.n);
    total += n;
    published += Number(row.published);
    byStatus[row.status] = (byStatus[row.status] ?? 0) + n;
    byReason[row.reason] = (byReason[row.reason] ?? 0) + n;
  }
  return { total, published, byStatus, byReason };
}

async function all(sql, text, values) {
  return sql.prepare(text).bind(...values).all();
}

async function one(sql, text, values) {
  return Number((await sql.prepare(text).bind(...values).first())?.n ?? 0);
}

/** `{ reports, mail }` for `section=ops`. Subscriber `enabled` is current; its delta is rows updated in the window. */
export async function readOpsMetrics(sql, range) {
  const { start, end, previousStart, previousEnd, from, to, previousFrom, previousTo } = range;
  const [runs, runsPrev, deliveries, deliveriesPrev, enabled, changed, changedPrev, mail, mailPrev] = await Promise.all([
    all(sql, RUNS_SQL, [from, to]),
    all(sql, RUNS_SQL, [previousFrom, previousTo]),
    all(sql, DELIVERY_SQL, [start, end]),
    all(sql, DELIVERY_SQL, [previousStart, previousEnd]),
    all(sql, MAIL_ENABLED_SQL, []),
    one(sql, MAIL_CHANGED_SQL, [start, end]),
    one(sql, MAIL_CHANGED_SQL, [previousStart, previousEnd]),
    all(sql, MAIL_DELIVERY_SQL, [start, end]),
    all(sql, MAIL_DELIVERY_SQL, [previousStart, previousEnd]),
  ]);
  const current = runsOf(runs);
  const previous = runsOf(runsPrev);
  const sent = tally(deliveries, "state", DELIVERY_STATES);
  const sentPrev = tally(deliveriesPrev, "state", DELIVERY_STATES);
  const mailNow = tally(mail, "status", MAIL_STATUSES);
  const mailWas = tally(mailPrev, "status", MAIL_STATUSES);
  const byKind = tally(enabled, "kind", MAIL_KINDS);
  const rate = successRate(sent.sent, sent.failed);
  const ratePrev = successRate(sentPrev.sent, sentPrev.failed);
  const mailRate = successRate(mailNow.sent, mailNow.failed);
  const mailRatePrev = successRate(mailWas.sent, mailWas.failed);
  return {
    reports: {
      runs: {
        total: current.total, published: current.published, byStatus: current.byStatus, byReason: current.byReason,
        previousTotal: previous.total, previousPublished: previous.published,
        delta: current.total - previous.total, publishedDelta: current.published - previous.published,
      },
      deliveries: {
        byState: sent, successRate: rate, previousByState: sentPrev, previousSuccessRate: ratePrev, delta: rateDelta(rate, ratePrev),
      },
    },
    mail: {
      subscribers: {
        enabled: byKind.weekly + byKind.release, byKind,
        updated: changed, previousUpdated: changedPrev, delta: changed - changedPrev,
      },
      deliveries: {
        byStatus: mailNow, successRate: mailRate, previousByStatus: mailWas, previousSuccessRate: mailRatePrev,
        delta: rateDelta(mailRate, mailRatePrev),
      },
    },
  };
}
