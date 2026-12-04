/**
 * section=users of GET /api/admin/metrics (#1088). Read-only aggregates. The response is counts
 * only: no account id, email or QQ number. The route adds the envelope. Weekly return cohorts stay
 * out until the usage-stats range query exists (the design's PR-2).
 */
import type { SqlDb } from '../db/sql.js';
import { eachDay, METRICS_ZONE, type MetricRange } from './range.js';
import type { MetricSection } from './section.js';

/** Rows older than the Shanghai day this many days ago are deleted (src/web-agent/chat.ts, edge-quota.ts). */
export const GUEST_CLEANUP_DAYS = 8;
/** Rows older than the UTC day this many days ago are deleted (src/accounts/login.ts). */
export const LOGIN_CLEANUP_DAYS = 2;
export const GUEST_CALENDAR = 'Asia/Shanghai';
export const LOGIN_CALENDAR = 'UTC';

/**
 * Every statement section=users runs. The plan test explains these; a SCAN fails that test.
 * `created_at > ''` and `user_id > ''` match every row and keep the plan a SEARCH of the existing
 * index. A bare COUNT(*) is planned as SCAN.
 */
export const USERS_METRICS_SQL = {
  events: `SELECT type,
  COUNT(*) FILTER (WHERE at >= ? AND at < ?) AS cur,
  COUNT(*) FILTER (WHERE at >= ? AND at < ?) AS prev,
  COUNT(*) FILTER (WHERE at >= ?) AS after_cur,
  COUNT(*) FILTER (WHERE at >= ?) AS after_prev
FROM account_events
WHERE type IN ('created', 'deleted', 'bound', 'unbound') AND at >= ?
GROUP BY type`,
  // A deleted account drops its binding row without an unbound event. Count deletions whose last
  // bind/unbind before the deletion was bind, so the snapshot can put that binding back.
  deletedBound: `SELECT
  COUNT(*) FILTER (WHERE d.at >= ?) AS after_cur,
  COUNT(*) FILTER (WHERE d.at >= ?) AS after_prev
FROM account_events d
WHERE d.type = 'deleted' AND d.at >= ?
AND (
  SELECT e.type FROM account_events e
  WHERE e.user_id = d.user_id AND e.type IN ('bound', 'unbound') AND e.at < d.at
  ORDER BY e.at DESC, e.seq DESC
  LIMIT 1
) = 'bound'`,
  accounts: `SELECT COUNT(*) AS n FROM users WHERE created_at > ''`,
  bound: `SELECT COUNT(*) AS n FROM qq_bindings WHERE status = 'bound' AND user_id > ''`,
  active: `SELECT
  COUNT(DISTINCT CASE WHEN day >= ? AND day <= ? THEN user_id END) AS cur,
  COUNT(DISTINCT CASE WHEN day >= ? AND day <= ? THEN user_id END) AS prev
FROM account_days
WHERE day >= ? AND day <= ?`,
  guest: `SELECT
  COALESCE(SUM(CASE WHEN window >= ? AND window <= ? THEN count END), 0) AS questions_cur,
  COALESCE(SUM(CASE WHEN window >= ? AND window <= ? THEN count END), 0) AS questions_prev,
  COALESCE(SUM(CASE WHEN window >= ? AND window <= ? AND ? > 0 AND count >= ? THEN 1 END), 0) AS caps_cur,
  COALESCE(SUM(CASE WHEN window >= ? AND window <= ? AND ? > 0 AND count >= ? THEN 1 END), 0) AS caps_prev
FROM rate_counters
WHERE namespace = 'web_guest:global' AND subject = '-' AND window >= ? AND window <= ?`,
  guestDays: `SELECT window AS day, count AS questions FROM rate_counters
WHERE namespace = 'web_guest:global' AND subject = '-' AND window >= ? AND window <= ?
ORDER BY window`,
  login: `SELECT
  COALESCE(SUM(CASE WHEN window >= ? AND window <= ? THEN count END), 0) AS cur,
  COALESCE(SUM(CASE WHEN window >= ? AND window <= ? THEN count END), 0) AS prev
FROM rate_counters
WHERE namespace = 'login:global' AND subject = '-' AND window >= ? AND window <= ?`,
  loginDays: `SELECT window AS day, count AS sends FROM rate_counters
WHERE namespace = 'login:global' AND subject = '-' AND window >= ? AND window <= ?
ORDER BY window`,
} as const;

export interface Compared {
  value: number;
  previous: number;
  delta: number;
  ratio: number | null;
}

export interface ComparedRate {
  value: number | null;
  previous: number | null;
  delta: number | null;
  ratio: number | null;
}

function compared(value: number, previous: number): Compared {
  return { value, previous, delta: value - previous, ratio: previous === 0 ? null : value / previous };
}

function comparedRate(value: number | null, previous: number | null): ComparedRate {
  return {
    value,
    previous,
    delta: value === null || previous === null ? null : value - previous,
    ratio: value === null || previous === null || previous === 0 ? null : value / previous,
  };
}

export interface UsersMetrics {
  timezone: typeof METRICS_ZONE;
  newAccounts: Compared;
  activeAccounts: Compared;
  deleted: Compared;
  bindings: {
    bound: Compared;
    rate: ComparedRate;
    accounts: Compared;
  };
  guest: {
    calendar: typeof GUEST_CALENDAR;
    cleanupDays: number;
    limit: number;
    questions: Compared;
    capHits: Compared;
    days: Array<{ day: string; questions: number; capped: boolean }>;
  };
  login: {
    calendar: typeof LOGIN_CALENDAR;
    cleanupDays: number;
    sends: Compared;
    days: Array<{ day: string; sends: number }>;
  };
}

const num = (value: unknown) => {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) throw new Error('metric aggregate was not a number');
  return n;
};

interface EventRow { type: string; cur: number; prev: number; after_cur: number; after_prev: number }
interface DayCount { day: string; questions?: number; sends?: number }

/**
 * Counts for one Melbourne range and the equal range before it.
 * `guestDaily` is the global visitor cap the quota writer enforced (0 turns visitors off).
 */
export async function usersMetrics(sql: SqlDb, range: MetricRange, guestDaily = 0): Promise<UsersMetrics> {
  const limit = Number.isSafeInteger(guestDaily) && guestDaily >= 0 ? guestDaily : 0;
  const [eventRows, deletedBound, accountsRow, boundRow, active, guest, guestDays, login, loginDays] = await Promise.all([
    sql.prepare(USERS_METRICS_SQL.events).bind(
      range.current.start, range.current.end,
      range.previous.start, range.current.start,
      range.current.end,
      range.current.start,
      range.previous.start,
    ).all<EventRow>(),
    sql.prepare(USERS_METRICS_SQL.deletedBound).bind(range.current.end, range.current.start, range.previous.start)
      .first<{ after_cur: number; after_prev: number }>(),
    sql.prepare(USERS_METRICS_SQL.accounts).first<{ n: number }>(),
    sql.prepare(USERS_METRICS_SQL.bound).first<{ n: number }>(),
    sql.prepare(USERS_METRICS_SQL.active).bind(
      range.from, range.to,
      range.previousFrom, range.previousTo,
      range.previousFrom, range.to,
    ).first<{ cur: number; prev: number }>(),
    sql.prepare(USERS_METRICS_SQL.guest).bind(
      range.from, range.to,
      range.previousFrom, range.previousTo,
      range.from, range.to, limit, limit,
      range.previousFrom, range.previousTo, limit, limit,
      range.previousFrom, range.to,
    ).first<{ questions_cur: number; questions_prev: number; caps_cur: number; caps_prev: number }>(),
    sql.prepare(USERS_METRICS_SQL.guestDays).bind(range.from, range.to).all<DayCount>(),
    sql.prepare(USERS_METRICS_SQL.login).bind(
      range.from, range.to,
      range.previousFrom, range.previousTo,
      range.previousFrom, range.to,
    ).first<{ cur: number; prev: number }>(),
    sql.prepare(USERS_METRICS_SQL.loginDays).bind(range.from, range.to).all<DayCount>(),
  ]);

  const event = (type: string) => eventRows.find(row => row.type === type);
  const created = event('created'), deleted = event('deleted'), boundEv = event('bound'), unboundEv = event('unbound');
  const liveAccounts = num(accountsRow?.n);
  const liveBound = num(boundRow?.n);
  // Stock at an instant E: today's rows, minus what happened at/after E, plus bindings removed by a later deletion.
  const accountsAt = (afterCreated: number, afterDeleted: number) => liveAccounts - afterCreated + afterDeleted;
  const boundAt = (afterBound: number, afterUnbound: number, lost: number) => liveBound - afterBound + afterUnbound + lost;
  const accountsCur = accountsAt(num(created?.after_cur), num(deleted?.after_cur));
  const accountsPrev = accountsAt(num(created?.after_prev), num(deleted?.after_prev));
  const boundCur = boundAt(num(boundEv?.after_cur), num(unboundEv?.after_cur), num(deletedBound?.after_cur));
  const boundPrev = boundAt(num(boundEv?.after_prev), num(unboundEv?.after_prev), num(deletedBound?.after_prev));
  const rate = (bound: number, accounts: number) => accounts > 0 ? bound / accounts : null;

  const guestByDay = new Map(guestDays.map(row => [String(row.day), num(row.questions)]));
  const loginByDay = new Map(loginDays.map(row => [String(row.day), num(row.sends)]));
  return {
    timezone: METRICS_ZONE,
    newAccounts: compared(num(created?.cur), num(created?.prev)),
    activeAccounts: compared(num(active?.cur), num(active?.prev)),
    deleted: compared(num(deleted?.cur), num(deleted?.prev)),
    bindings: {
      bound: compared(boundCur, boundPrev),
      rate: comparedRate(rate(boundCur, accountsCur), rate(boundPrev, accountsPrev)),
      accounts: compared(accountsCur, accountsPrev),
    },
    guest: {
      calendar: GUEST_CALENDAR,
      cleanupDays: GUEST_CLEANUP_DAYS,
      limit,
      questions: compared(num(guest?.questions_cur), num(guest?.questions_prev)),
      capHits: compared(num(guest?.caps_cur), num(guest?.caps_prev)),
      days: eachDay(range.from, range.to).map(day => {
        const questions = guestByDay.get(day) ?? 0;
        return { day, questions, capped: limit > 0 && questions >= limit };
      }),
    },
    login: {
      calendar: LOGIN_CALENDAR,
      cleanupDays: LOGIN_CLEANUP_DAYS,
      sends: compared(num(login?.cur), num(login?.prev)),
      days: eachDay(range.from, range.to).map(day => ({ day, sends: loginByDay.get(day) ?? 0 })),
    },
  };
}

export const usersSection: MetricSection = {
  id: 'users',
  accounts: true,
  load: (sql, range, opts) => usersMetrics(sql, range, opts?.guestDaily ?? 0),
};
