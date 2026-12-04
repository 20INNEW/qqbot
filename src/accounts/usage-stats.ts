import type { SqlDb } from '../db/sql.js';
import { parseReportPath } from '../../gateway/lib/report-permalink.js';

/**
 * #796: two daily summaries in the site's D1 (gateway/migrations/0023_usage_daily.sql), and the admin card that
 * reads them. Only ids and counts are stored: no IP, no full User-Agent, no address, no email.
 *
 * - account_days: one row per account per Melbourne day with a signed-in request. Written by the Worker with
 *   INSERT OR IGNORE each time it resolves a session; no in-memory cache, so the second request of the day
 *   changes no row. Deleting an account deletes its rows (foreign key, indexed).
 * - crawler_daily: requests of known crawlers per day, bot, page kind and status class. Written by the Worker in
 *   waitUntil; a failed write is dropped and never touches the response. Other visitors write nothing.
 *
 * No Node-only imports: the Worker loads this file.
 */

export const USAGE_DAY_ZONE = 'Australia/Melbourne';
const DAY_MS = 86_400_000;
const format = new Intl.DateTimeFormat('en-CA', { timeZone: USAGE_DAY_ZONE });
export const usageDay = (at: number): string => format.format(new Date(at));

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * DAY_MS).toISOString().slice(0, 10);
}
/** Monday of the week a day is in. */
export function weekOf(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(day, dow === 0 ? -6 : 1 - dow);
}

export const MARK_ACTIVE_SQL = 'INSERT OR IGNORE INTO account_days (day, user_id) VALUES (?, ?)';
/** True when this was the account's first signed-in request of the day. */
export async function markActiveDay(sql: SqlDb, userId: string, at: number): Promise<boolean> {
  return (await sql.prepare(MARK_ACTIVE_SQL).bind(usageDay(at), userId).run()).changes === 1;
}

/** Known crawlers by User-Agent token, first match wins. The stored name is the left column, never the header itself. */
export const CRAWLERS: ReadonlyArray<readonly [string, RegExp]> = [
  ['Googlebot', /\bGooglebot\b/i],
  ['Bingbot', /\bbingbot\b/i],
  ['Baiduspider', /\bBaiduspider\b/i],
  ['YandexBot', /\bYandexBot\b/i],
  ['DuckDuckBot', /\bDuckDuckBot\b/i],
  ['Applebot', /\bApplebot\b/i],
  ['Sogou', /\bSogou web spider\b/i],
  ['360Spider', /\b360Spider\b/i],
  ['YisouSpider', /\bYisouSpider\b/i],
  ['Bytespider', /\bBytespider\b/i],
  ['OAI-SearchBot', /\bOAI-SearchBot\b/i],
  ['ChatGPT-User', /\bChatGPT-User\b/i],
  ['GPTBot', /\bGPTBot\b/i],
  ['PerplexityBot', /\bPerplexityBot\b/i],
  ['Perplexity-User', /\bPerplexity-User\b/i],
  ['Claude-User', /\bClaude-User\b/i],
  ['Claude-SearchBot', /\bClaude-SearchBot\b/i],
  ['ClaudeBot', /\bClaudeBot\b/i],
  ['Amazonbot', /\bAmazonbot\b/i],
  ['Meta-ExternalAgent', /\bmeta-externalagent\b/i],
  ['CCBot', /\bCCBot\b/i],
];

export function crawlerOf(userAgent: string | null | undefined): string | undefined {
  if (!userAgent) return undefined;
  for (const [name, re] of CRAWLERS) if (re.test(userAgent)) return name;
  return undefined;
}

// Existing values stay. New ones are pages and files that used to fall through to `other`
// (or `/?view=reports`, which used to be `home`). `other` is only a path that matches nothing here.
// Do not fold og, icons or these pages back into `other`.
export const PAGE_KINDS = [
  'home', 'qa', 'answer', 'k', 'topics', 'sitemap', 'robots', 'llms',
  'trends', 'interviews', 'reports', 'about', 'search', 'login', 'account', 'bind', 'workspace', 'admin', 'updates', 'unsubscribe', 'u',
  'og', 'icon', 'mascot', 'probe', 'other',
] as const;
export type PageKind = typeof PAGE_KINDS[number];

// Same shape as gateway/lib/spa-routes.js. A name that is not a contributor page stays `other`.
const CONTRIBUTOR_PAGE = /^\/u\/(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2}){1,200}$/;
const OG_PATH = /^\/og\.(?:png|jpe?g|webp)$/;
const ICON_PATH = /^\/(?:favicon\.(?:ico|png|svg|gif|jpe?g|webp)|apple-touch-icon(?:-(?:precomposed|\d+x\d+)){0,2}\.png)$/;

// #1506: sensitive-file probes (secrets, keys, credentials, VCS and config dumps, path traversal). Matched on the
// decoded path only; the path itself is never stored, only the kind `probe`.
const PROBE_SEGMENT = /(?:^|\/)\.(?:env[^/]*|ssh|aws|git|svn|hg|npmrc|netrc|htpasswd|htaccess|docker|kube|bash_history|DS_Store)(?:\/|$)/i;
const PROBE_FILE = /(?:^|\/)(?:id_(?:rsa|dsa|ecdsa|ed25519)|credentials?(?:\.[a-z]+)?|secrets?\.(?:json|ya?ml)|wp-config\.php[^/]*|config\.(?:php|ya?ml|json)\.(?:bak|old|save|orig)|[^/]*\.(?:pem|key|pfx|p12|sql|sqlite3?))$/i;
function decoded(pathname: string): string {
  try { return decodeURIComponent(pathname); } catch { return pathname; }
}
export function isProbePath(pathname: string): boolean {
  const p = decoded(decoded(pathname)).replace(/\\/g, '/');
  return /(?:^|\/)\.\.(?:\/|$)/.test(p) || PROBE_SEGMENT.test(p) || PROBE_FILE.test(p);
}

/** The counted path of a request. API and hashed `/assets/` get undefined: they are not counted.
 *  `other` is an unknown path, not a leftover page. */
export function pageKind(pathname: string, search = ''): PageKind | undefined {
  if (pathname === '/api' || pathname.startsWith('/api/') || pathname.startsWith('/assets/')) return undefined;
  if (isProbePath(pathname)) return 'probe';
  if (OG_PATH.test(pathname)) return 'og';
  if (ICON_PATH.test(pathname)) return 'icon';
  if (pathname === '/mail-mascot.png') return 'mascot';
  if (pathname === '/' || pathname === '/index.html') {
    const view = new URLSearchParams(search).get('view');
    if (view === 'qa') return 'qa';
    if (view === 'reports') return 'reports';
    return 'home';
  }
  if (pathname === '/qa' || pathname.startsWith('/qa/') || pathname === '/discussions') return 'qa';
  if (pathname === '/entries' || pathname.startsWith('/a/') || pathname === '/picks') return 'answer';
  if (pathname === '/k' || pathname.startsWith('/k/') || pathname === '/knowledge') return 'k';
  if (pathname === '/topics' || pathname.startsWith('/topics/')) return 'topics';
  if (/^\/sitemap[\w-]*\.xml$/.test(pathname)) return 'sitemap';
  if (pathname === '/robots.txt') return 'robots';
  if (pathname === '/llms.txt' || pathname === '/llms-full.txt') return 'llms';
  if (pathname === '/trends') return 'trends';
  if (pathname === '/interviews') return 'interviews';
  if (pathname === '/reports' || Boolean(parseReportPath(pathname))) return 'reports';
  if (pathname === '/about') return 'about';
  if (pathname === '/search') return 'search';
  if (pathname === '/login') return 'login';
  if (pathname === '/account') return 'account';
  if (pathname === '/account/bind') return 'bind';
  if (pathname === '/home') return 'workspace';
  if (pathname === '/admin' || pathname === '/admin/') return 'admin';
  if (pathname === '/updates') return 'updates';
  if (pathname === '/unsubscribe') return 'unsubscribe';
  if (CONTRIBUTOR_PAGE.test(pathname)) return 'u';
  return 'other';
}

export function statusClass(status: number): '2xx' | '3xx' | '4xx' | '5xx' {
  return status >= 500 ? '5xx' : status >= 400 ? '4xx' : status >= 300 ? '3xx' : '2xx';
}

export const COUNT_CRAWL_SQL = `INSERT INTO crawler_daily (day, bot, kind, status, count) VALUES (?, ?, ?, ?, 1)
ON CONFLICT (day, bot, kind, status) DO UPDATE SET count = count + 1`;

/** #1506: bots whose name starts with this prefix matched a crawler User-Agent but Cloudflare did not verify them. */
export const UNVERIFIED_PREFIX = 'unverified:';

/**
 * The crawl to count for this request, or undefined for anything that is not a known crawler fetching a page.
 * `verifiedCategory` is `request.cf.verifiedBotCategory`: a non-empty string means Cloudflare verified the bot.
 * Anything else (empty, missing, or no `cf` object at all) is stored as `unverified:<name>`, so a scanner that
 * only copies a User-Agent never counts toward ClaudeBot or GPTBot.
 */
export function crawlOf(userAgent: string | null | undefined, pathname: string, search: string, status: number, verifiedCategory?: unknown) {
  const name = crawlerOf(userAgent);
  const kind = name && pageKind(pathname, search);
  if (!name || !kind) return undefined;
  const verified = typeof verifiedCategory === 'string' && verifiedCategory.trim() !== '';
  return { bot: verified ? name : UNVERIFIED_PREFIX + name, kind, status: statusClass(status) };
}

export async function countCrawl(sql: SqlDb, crawl: { bot: string; kind: PageKind; status: string }, at: number): Promise<void> {
  await sql.prepare(COUNT_CRAWL_SQL).bind(usageDay(at), crawl.bot, crawl.kind, crawl.status).run();
}

export interface UsageWeek {
  /** Monday, Melbourne day. */
  week: string;
  /** Accounts with at least one signed-in day in the week; null before recording started. */
  active: number | null;
  newAccounts: number;
  /** Of the week's new accounts, how many had a signed-in day the week after; null until that week is over or before recording started. */
  returnedNextWeek: number | null;
}
export interface UsageStats {
  /** First recorded account day, or null when nothing is recorded yet. */
  since: string | null;
  weeks: UsageWeek[];
  crawlers: { from: string; to: string; items: Array<{ bot: string; verified: boolean; total: number; statuses: Record<'2xx' | '3xx' | '4xx' | '5xx', number>; errors: number; kinds: Partial<Record<PageKind, number>>; kindErrors: Partial<Record<PageKind, number>> }> };
}

export const USAGE_WEEKS = 8;
export const CRAWLER_DAYS = 7;
/**
 * Longest `to` as a day offset from `from` (#1090). `to` may be this many days after `from`
 * (a non-leap Jan 1 through the next Jan 1). Longer than that is a 400.
 */
export const USAGE_RANGE_SPAN = 365;
const USAGE_RANGE_ERROR = '时间范围不正确';
/** Upper bound that keeps `day <= ?` a primary-key range when the card is not clipped. Not a stored day. */
const OPEN_DAY = '9999-12-31';

/** Monday of a stored `YYYY-MM-DD`, the same week `weekOf` returns. The column is already a Melbourne day. */
function weekSql(column: string): string {
  return `date(${column}, '-' || ((cast(strftime('%w', ${column}) as integer) + 6) % 7) || ' days')`;
}

const activeWeek = weekSql('day');
const returnWeek = weekSql('d.day');
export const USAGE_SINCE_SQL = 'SELECT MIN(day) AS since FROM account_days';
/** Binds: day from, day to. Both inclusive. */
export const USAGE_ACTIVE_SQL = `SELECT ${activeWeek} AS week, COUNT(DISTINCT user_id) AS n FROM account_days WHERE day >= ? AND day <= ? GROUP BY ${activeWeek}`;
/** Binds: day from, day to, created_at from (inclusive), created_at to (exclusive). Cohort rows only, via account_days_user. */
export const USAGE_RETURN_SQL = `SELECT d.user_id AS user_id, ${returnWeek} AS week FROM account_days d WHERE d.day >= ? AND d.day <= ? AND d.user_id IN (SELECT id FROM users WHERE created_at >= ? AND created_at < ?) GROUP BY d.user_id, ${returnWeek}`;
export const USAGE_USERS_SQL = 'SELECT id, created_at FROM users WHERE created_at >= ? AND created_at < ?';
export const USAGE_CRAWLER_SQL = 'SELECT bot, kind, status, SUM(count) AS n FROM crawler_daily WHERE day >= ? AND day <= ? GROUP BY bot, kind, status';

export interface UsageRange { from: string; to: string }

function isUsageDay(day: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/**
 * `from` and `to` together, or neither. Dates are Melbourne calendar days, not instants.
 * Undefined means the caller asked for the historical card window.
 */
export function parseUsageRange(params: URLSearchParams): UsageRange | { error: string } | undefined {
  const froms = params.getAll('from'), tos = params.getAll('to');
  if (froms.length === 0 && tos.length === 0) return undefined;
  const from = froms[0], to = tos[0];
  if (froms.length !== 1 || tos.length !== 1 || from === undefined || to === undefined || !isUsageDay(from) || !isUsageDay(to) || from > to || addDays(from, USAGE_RANGE_SPAN) < to) {
    return { error: USAGE_RANGE_ERROR };
  }
  return { from, to };
}

interface UsageWindow {
  weekFrom: string;
  weekTo: string;
  activeFrom: string;
  activeTo: string;
  /** When set, a signup counts only if its Melbourne day is inside [activeFrom, activeTo]. */
  clip: boolean;
  crawlFrom: string;
  crawlTo: string;
  crawlLabelTo: string;
  signupFrom: string;
  signupTo: string;
}

function usageWindow(today: string, thisWeek: string, range: UsageRange | undefined): UsageWindow {
  if (!range) {
    const weekFrom = addDays(thisWeek, -7 * (USAGE_WEEKS - 1));
    return {
      weekFrom, weekTo: thisWeek,
      activeFrom: weekFrom, activeTo: OPEN_DAY, clip: false,
      crawlFrom: addDays(today, -(CRAWLER_DAYS - 1)), crawlTo: OPEN_DAY, crawlLabelTo: today,
      signupFrom: weekFrom, signupTo: addDays(thisWeek, 6),
    };
  }
  return {
    weekFrom: weekOf(range.from), weekTo: weekOf(range.to),
    activeFrom: range.from, activeTo: range.to, clip: true,
    crawlFrom: range.from, crawlTo: range.to, crawlLabelTo: range.to,
    signupFrom: range.from, signupTo: range.to,
  };
}

/** UTC instants that cover every Melbourne offset of [fromDay, toDay], inclusive. `to` is exclusive. */
function createdBounds(fromDay: string, toDay: string): { from: string; to: string } {
  return {
    from: new Date(Date.parse(`${fromDay}T00:00:00.000Z`) - DAY_MS).toISOString(),
    to: new Date(Date.parse(`${addDays(toDay, 2)}T00:00:00.000Z`)).toISOString(),
  };
}

/**
 * The admin card (#796), or one Melbourne range (#1090). Five indexed reads, none a scan of a growing table
 * (test/usage-daily.ts, test/account-query-plans.ts). Which week a signup falls in stays in JS: SQLite has no
 * Melbourne zone, and a fixed offset is wrong across DST.
 * Crawler `kind` and `kindErrors` stay with #1084. This function only chooses the day window.
 */
export async function usageStats(sql: SqlDb, now: number, range?: UsageRange): Promise<UsageStats> {
  const today = usageDay(now), thisWeek = weekOf(today);
  const win = usageWindow(today, thisWeek, range);
  const created = createdBounds(win.signupFrom, win.signupTo);
  // Next-week return reads the week after each cohort week, which can extend past `to`. Activity and signups do not.
  const returnFrom = addDays(win.weekFrom, 7), returnTo = addDays(win.weekTo, 13);
  const [sinceRow, activeRows, users, returns, crawls] = await Promise.all([
    sql.prepare(USAGE_SINCE_SQL).first<{ since: string | null }>(),
    sql.prepare(USAGE_ACTIVE_SQL).bind(win.activeFrom, win.activeTo).all<{ week: string; n: number }>(),
    sql.prepare(USAGE_USERS_SQL).bind(created.from, created.to).all<{ id: string; created_at: string }>(),
    sql.prepare(USAGE_RETURN_SQL).bind(returnFrom, returnTo, created.from, created.to).all<{ user_id: string; week: string }>(),
    sql.prepare(USAGE_CRAWLER_SQL).bind(win.crawlFrom, win.crawlTo).all<{ bot: string; kind: PageKind; status: string; n: number }>(),
  ]);
  const since = sinceRow?.since ?? null;
  const activeBy = new Map<string, number>();
  for (const r of activeRows) activeBy.set(r.week, Number(r.n) || 0);
  const returned = new Set<string>();
  for (const r of returns) returned.add(`${r.user_id}\0${r.week}`);
  const newBy = new Map<string, string[]>();
  for (const u of users) {
    const at = Date.parse(u.created_at);
    if (!Number.isFinite(at)) continue;
    const day = usageDay(at);
    if (win.clip && (day < win.activeFrom || day > win.activeTo)) continue;
    const w = weekOf(day);
    if (w < win.weekFrom || w > win.weekTo) continue;
    newBy.set(w, [...newBy.get(w) ?? [], u.id]);
  }
  // A week counts as recorded once recording started on or before its Sunday. `since` is the first day ever, not the range.
  const recorded = (week: string) => since !== null && since <= addDays(week, 6);
  const weeks: UsageWeek[] = [];
  for (let week = win.weekFrom; week <= win.weekTo; week = addDays(week, 7)) {
    const next = addDays(week, 7);
    const cohort = newBy.get(week) ?? [];
    const nextDone = next < thisWeek;
    weeks.push({
      week,
      active: recorded(week) ? activeBy.get(week) ?? 0 : null,
      newAccounts: cohort.length,
      returnedNextWeek: nextDone && recorded(next) ? cohort.filter(id => returned.has(`${id}\0${next}`)).length : null,
    });
  }
  const bots = new Map<string, UsageStats['crawlers']['items'][number]>();
  for (const r of crawls) {
    let b = bots.get(r.bot);
    if (!b) bots.set(r.bot, b = { bot: r.bot, verified: !r.bot.startsWith(UNVERIFIED_PREFIX), total: 0, statuses: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 }, errors: 0, kinds: {}, kindErrors: {} });
    const n = Number(r.n) || 0;
    b.total += n;
    if (r.status in b.statuses) b.statuses[r.status as keyof typeof b.statuses] += n;
    b.kinds[r.kind] = (b.kinds[r.kind] ?? 0) + n;
    // 4xx and 5xx only, same as the bot total. 3xx (the legacy redirects) is not an error.
    if (r.status === '4xx' || r.status === '5xx') {
      b.errors += n;
      b.kindErrors[r.kind] = (b.kindErrors[r.kind] ?? 0) + n;
    }
  }
  return { since, weeks, crawlers: { from: win.crawlFrom, to: win.crawlLabelTo, items: [...bots.values()].sort((a, b) => b.total - a.total || a.bot.localeCompare(b.bot)) } };
}
