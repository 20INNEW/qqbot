/**
 * Time in a turn's input (#1152): the current time line, and the time of every background item, rendered at
 * assembly from the stored UTC instants. Pure, no Node imports: the bot, the group Worker and the web Worker share it.
 * Never put any of this in a system prompt; the prefix cache depends on it staying fixed.
 */
import { DEFAULT_REPORT_TIME_ZONE } from './report-calendar.js';

/** The instant a turn is assembled at and the calendar its times are shown in. */
export interface TurnClock { now: number; zone: string }

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** A pause at least this long between shown chat lines, or since the newest one, is marked. */
export const QUIET_GAP_MS = 2 * HOUR;
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** REPORT_TIME_ZONE on the Workers, else the report calendar's default; an unknown zone falls back too. */
export function validTimeZone(zone: unknown): string {
  if (typeof zone !== 'string' || !zone.trim()) return DEFAULT_REPORT_TIME_ZONE;
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone.trim() }); return zone.trim(); } catch { return DEFAULT_REPORT_TIME_ZONE; }
}
export const defaultClock = (now = Date.now()): TurnClock => ({ now, zone: DEFAULT_REPORT_TIME_ZONE });

const formatters = new Map<string, Intl.DateTimeFormat>();
interface Local { year: number; month: number; day: number; hm: string; weekday: string; dayNumber: number }
function local(at: number, zone: string): Local {
  let f = formatters.get(zone);
  if (!f) formatters.set(zone, f = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  const parts = Object.fromEntries(f.formatToParts(new Date(at)).map(p => [p.type, p.value]));
  const year = Number(parts.year), month = Number(parts.month), day = Number(parts.day);
  const dayNumber = Date.UTC(year, month - 1, day) / DAY;
  return { year, month, day, hm: `${parts.hour}:${parts.minute}`, weekday: WEEKDAYS[new Date(dayNumber * DAY).getUTCDay()]!, dayNumber };
}
const zoneName = (zone: string) => zone === 'Asia/Shanghai' ? '北京时间' : zone;

/** 「3 小时」「2 天」: a pause or an age, rounded down. */
export function durationText(ms: number): string {
  if (ms < HOUR) return `${Math.max(1, Math.floor(ms / MINUTE))} 分钟`;
  if (ms < 2 * DAY) return `${Math.floor(ms / HOUR)} 小时`;
  return `${Math.floor(ms / DAY)} 天`;
}
/** 「刚刚」「3 分钟前」「5 小时前」「2 天前」. A time after `now` (clock skew) reads as just now. */
export const agoText = (at: number, now: number) => now - at < MINUTE ? '刚刚' : `${durationText(now - at)}前`;

/** 「10月24日 15:04」, with the year when it is not the current one. */
function dateTime(at: number, clock: TurnClock): string {
  const t = local(at, clock.zone), year = t.year === local(clock.now, clock.zone).year ? '' : `${t.year}年`;
  return `${year}${t.month}月${t.day}日 ${t.hm}`;
}

/** 「10月24日 15:04」 without the age: model input that has to write dates (#1171 compaction). Unreadable as stored. */
export function dateStamp(iso: string, clock: TurnClock): string {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? dateTime(at, clock) : iso;
}

/** A remembered QA turn: 「10月24日 15:04，3 小时前」. An unreadable stored time is shown as stored. */
export function turnStamp(iso: string, clock: TurnClock): string {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? `${dateTime(at, clock)}，${agoText(at, clock.now)}` : iso;
}

/** A recent chat line: relative within the hour, then 今天 / 昨天 with the clock time, then the date. */
export function lineTime(at: number, clock: TurnClock): string {
  if (clock.now - at < HOUR) return agoText(at, clock.now);
  const days = local(clock.now, clock.zone).dayNumber - local(at, clock.zone).dayNumber, hm = local(at, clock.zone).hm;
  return days === 0 ? `今天 ${hm}` : days === 1 ? `昨天 ${hm}` : dateTime(at, clock);
}

/**
 * The host's line in every turn's user message: the date, weekday and clock time, and that the model's own
 * knowledge stops at its training cutoff, so anything about today or the latest state is searched for.
 */
export function currentTimeNote(clock: TurnClock): string {
  const t = local(clock.now, clock.zone);
  return `【当前时间：${t.year}年${t.month}月${t.day}日 星期${t.weekday} ${t.hm}（${zoneName(clock.zone)}）。你的训练知识有截止日期，问到今天、最近、最新、版本、价格这类会变的事，先搜索再回答，不要凭记忆当成现在的情况。】\n`;
}
