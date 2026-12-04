// Same calendar day as src/report-time.ts dayIn, without loading bot config.
// The zone defaults to the report calendar's default. Set REPORT_TIME_ZONE on the Worker to match the origin.
export const REPORT_ZONE_DEFAULT = "Asia/Shanghai";

export function reportZone(env) {
  const zone = String(env?.REPORT_TIME_ZONE || REPORT_ZONE_DEFAULT);
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone });
    return zone;
  } catch {
    return REPORT_ZONE_DEFAULT;
  }
}

// One formatter per zone. Building an Intl.DateTimeFormat costs about 0.1 ms, and the
// projection routes ask for a day per message (#335).
const formatters = new Map();

export function publicDay(t, zone = REPORT_ZONE_DEFAULT) {
  const date = new Date(t);
  if (!Number.isFinite(date.getTime())) return "";
  let format = formatters.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", { timeZone: zone });
    formatters.set(zone, format);
  }
  return format.format(date);
}

function nextCivilDay(day) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

// First UTC instant whose civil day in `zone` is `day`. Binary search: the zone's offset is not a fixed number.
function civilStart(day, zone) {
  const [y, m, d] = day.split("-").map(Number);
  let lo = Date.UTC(y, m - 1, d - 1);
  let hi = Date.UTC(y, m - 1, d + 1);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (publicDay(new Date(mid).toISOString(), zone) < day) lo = mid + 1;
    else hi = mid;
  }
  return new Date(lo).toISOString();
}

/** [start, end) UTC instants covering civil days `from`..`to`. An empty side is unbounded.
 * Admin lists compare these to stored timestamps so a Shanghai day is not the UTC date (#1082). */
export function instantRange(from, to, zone = REPORT_ZONE_DEFAULT) {
  return [from ? civilStart(from, zone) : "0001-01-01T00:00:00.000Z", to ? civilStart(nextCivilDay(to), zone) : "9999-01-01T00:00:00.000Z"];
}

/** Monday of a civil day, as another civil day. */
export function weekStartDay(day) {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  const utc = new Date(Date.UTC(y, m - 1, d));
  const dow = utc.getUTCDay();
  utc.setUTCDate(utc.getUTCDate() - (dow === 0 ? 6 : dow - 1));
  return utc.toISOString().slice(0, 10);
}

/** 距离报告时区下一个日历日 00:00 还有几秒，至少 1。网页每日额度按这个日界重置（src/web-agent/edge-quota.ts）。 */
export function secondsUntilNextDay(now, zone = REPORT_ZONE_DEFAULT) {
  const next = Date.parse(civilStart(nextCivilDay(publicDay(now, zone)), zone));
  return Math.max(1, Math.ceil((next - now) / 1000));
}
