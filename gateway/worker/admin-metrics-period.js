// Shared range for GET /api/admin/metrics (#1087, #1088, #1089). Days are Australia/Melbourne calendar
// days, the same zone as account days and session files. The previous window is the equal number of
// days immediately before `from`. Sibling sections import this and do not reparse the query.
//
// dayIn / addDays / instantAt match src/report-calendar.ts. Copied so this file stays plain
// JavaScript the Worker bundles without pulling the report calendar's other exports.

export const METRICS_ZONE = "Australia/Melbourne";
/** Inclusive. A non-leap year is 365 days; a leap year is 366. One day past that is rejected. */
export const MAX_DAYS = 366;

const DAY_MS = 86_400_000;
const formatters = new Map();

function formatter(kind) {
  let found = formatters.get(kind);
  if (!found) {
    found = kind === "day"
      ? new Intl.DateTimeFormat("en-CA", { timeZone: METRICS_ZONE })
      : new Intl.DateTimeFormat("en-GB", { timeZone: METRICS_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    formatters.set(kind, found);
  }
  return found;
}

function dayIn(t) {
  return formatter("day").format(new Date(t));
}

function clockIn(t) {
  return formatter("clock").format(new Date(t));
}

export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The instant the Melbourne wall clock first shows `hhmm` on `date`. */
export function instantAt(date, hhmm) {
  const start = Date.parse(`${date}T00:00:00Z`) - 14 * 3_600_000;
  for (let t = start; t <= start + 52 * 3_600_000; t += 60_000) {
    if (dayIn(t) === date && clockIn(t) >= hhmm) return new Date(t).toISOString();
  }
  throw new Error("cannot resolve local time");
}

function validDay(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [y, m, d] = day.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return utc.getUTCFullYear() === y && utc.getUTCMonth() === m - 1 && utc.getUTCDate() === d;
}

function dayNumber(day) {
  const [y, m, d] = day.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

/**
 * `{ error }` is a 400 message. Otherwise the Melbourne window, its previous twin, and the UTC
 * instants of each window: `start` inclusive, `end` exclusive.
 */
export function parseMetricsQuery(params, now = Date.now()) {
  const section = params.get("section") ?? "";
  if (!/^[a-z]{1,20}$/.test(section)) return { error: "未知的 section" };
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  if (!validDay(from) || !validDay(to) || from > to) return { error: "日期无效" };
  const days = dayNumber(to) - dayNumber(from) + 1;
  if (days > MAX_DAYS) return { error: "区间过长" };
  const previousTo = addDays(from, -1);
  const previousFrom = addDays(previousTo, -(days - 1));
  return {
    section, from, to, previousFrom, previousTo, days,
    start: instantAt(from, "00:00"),
    end: instantAt(addDays(to, 1), "00:00"),
    previousStart: instantAt(previousFrom, "00:00"),
    previousEnd: instantAt(addDays(previousTo, 1), "00:00"),
    asOf: new Date(now).toISOString(),
  };
}

/** How many rows a window added, against the previous window. */
export function flow(added, previousAdded) {
  return { added, previousAdded, delta: added - previousAdded };
}

/** sent / (sent + failed). In-flight and unknown rows stay in the counts and out of the rate. */
export function successRate(sent, failed) {
  const denom = sent + failed;
  return denom ? Math.round((sent / denom) * 10_000) / 10_000 : null;
}

export function rateDelta(current, previous) {
  if (current == null || previous == null) return null;
  return Math.round((current - previous) * 10_000) / 10_000;
}
