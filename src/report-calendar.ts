/**
 * The report calendar's pure arithmetic (#88), without the config import, so the group Worker can bundle it
 * (#334 第 6 项). src/report-time.ts re-exports all of it and adds the configured zone and schedule.
 *
 * Report calendar (#88). Reports, "today" and public day filters follow one configurable zone,
 * `config.dashboard.reportTimeZone` (default Asia/Shanghai, where the group members live).
 *
 * The zone is also a property of every generated report: reports and coverage manifests written
 * before this setting existed carry no zone and were built on the Melbourne calendar, so they are
 * always validated with LEGACY_REPORT_TIME_ZONE. Changing the setting never invalidates them.
 *
 * Storage partitioning (session-log and stats day files) is deliberately NOT tied to this zone:
 * see STORAGE_TIME_ZONE.
 */
export const DEFAULT_REPORT_TIME_ZONE = 'Asia/Shanghai';
export const LEGACY_REPORT_TIME_ZONE = 'Australia/Melbourne';
/** Day-file partition key for session logs, stats and token buckets. Existing files are named on
 * this calendar and crash recovery looks rows up by it, so changing it would need a migration. */
export const STORAGE_TIME_ZONE = 'Australia/Melbourne';

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string, kind: 'day' | 'clock' | 'local'): Intl.DateTimeFormat {
  const key = `${kind}:${zone}`;
  let f = formatters.get(key);
  if (!f) {
    f = kind === 'day' ? new Intl.DateTimeFormat('en-CA', { timeZone: zone })
      : kind === 'clock' ? new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      : new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    formatters.set(key, f);
  }
  return f;
}

export function validTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone) return false;
  try { new Intl.DateTimeFormat('en-CA', { timeZone: zone }); return true; } catch { return false; }
}

/** YYYY-MM-DD of an instant in `zone`. */
export function dayIn(t: string | number | Date, zone: string): string {
  return formatter(zone, 'day').format(new Date(t));
}
/** HH:mm (24h) of an instant in `zone`. */
export function clockIn(t: string | number | Date, zone: string): string {
  return formatter(zone, 'clock').format(new Date(t));
}
/** "YYYY-MM-DD HH:mm:ss" of an instant in `zone` (for model-facing prompts). */
export function localTimeIn(t: string | number | Date, zone: string): string {
  return formatter(zone, 'local').format(new Date(t));
}

/** Last millisecond of calendar day `date` in `zone` (UTC-12..UTC+14, DST and :30/:45 offsets). */
export function endOfDayIn(date: string, zone: string): string {
  const anchor = Date.parse(`${date}T00:00:00Z`) - 14 * 3_600_000;
  let lastHour = NaN;
  for (let hour = 0; hour <= 52; hour++) if (dayIn(anchor + hour * 3_600_000, zone) === date) lastHour = anchor + hour * 3_600_000;
  if (!Number.isFinite(lastHour)) throw new Error('cannot resolve end of day');
  let lastMinute = lastHour;
  for (let m = 1; m < 60; m++) if (dayIn(lastHour + m * 60_000, zone) === date) lastMinute = lastHour + m * 60_000;
  return new Date(lastMinute + 59_999).toISOString();
}

/** YYYY-MM-DD shifted by whole days (pure calendar arithmetic). */
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The instant at which the wall clock in `zone` first shows `hhmm` on `date` (a DST gap yields the next valid minute). */
export function instantAt(date: string, hhmm: string, zone: string): string {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) throw new Error('invalid HH:mm');
  const start = Date.parse(`${date}T00:00:00Z`) - 14 * 3_600_000;
  for (let t = start; t <= start + 52 * 3_600_000; t += 60_000) {
    if (dayIn(t, zone) === date && clockIn(t, zone) >= hhmm) return new Date(t).toISOString();
  }
  throw new Error('cannot resolve local time');
}

export interface ReportSchedule { dailyAt: string; weeklyAt: string; weeklyOn: number; sendAt: string }
export const DEFAULT_REPORT_SCHEDULE: Readonly<ReportSchedule> = Object.freeze({ dailyAt: '00:10', weeklyAt: '00:20', weeklyOn: 1, sendAt: '08:30' });
/** Minutes after midnight for an HH:mm string. */
export const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** Day of week (0 = Sunday) of a calendar date. */
export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
