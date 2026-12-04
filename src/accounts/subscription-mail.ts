import crypto from 'node:crypto';
import type { SqlDb } from '../db/sql.js';
import type { MailMessage, SendResult } from './mailer.js';
import { MAIL_MASCOT } from './login-mail.js';
import {
  escapeHtml, MAIL_HEADING, MAIL_MONO, MAIL_SANS, mailButton, mailColors, mailHeading, mailHero, mailParagraph, mailRule,
  renderMailDocument, safeUrl, SUBSCRIPTION_MAIL_CSS,
} from './mail-layout.js';

/**
 * Mail a site user turned on themselves (#1035): 每周一封夹夹周报 and 新版本公告. Both are off for every account
 * until the account turns them on, and every mail carries a one-click unsubscribe for that one kind. The mail holds
 * public content only: entry titles, conclusions and links, the release notes. Never an address, a QQ id or a quote.
 *
 * The site Worker's cron runs this on D1 (gateway/worker/subscription-mail.js); nothing here reads configuration or
 * the clock on its own.
 */
export const MAIL_KINDS = ['weekly', 'release'] as const;
export type MailKind = typeof MAIL_KINDS[number];
export type Subscriptions = Record<MailKind, boolean>;
export const isMailKind = (k: unknown): k is MailKind => typeof k === 'string' && (MAIL_KINDS as readonly string[]).includes(k);

export const UNSUBSCRIBE_PATH = '/api/mail/unsubscribe';
export const UNSUBSCRIBE_PAGE = 'unsubscribe';
/** A release whose date, or the first weekly report ever seen whose last day, is older than this is never mailed. */
export const STALE_AFTER_DAYS = 3;
/**
 * A weekly report is mailed until this many days after it was published, however late its week ended (#1250). The
 * publish time is the cloud run's, or, without one, the first time this cron saw the report. Configurable per run.
 */
export const WEEKLY_GRACE_DAYS = 7;
/**
 * A weekly report with no publish time (the bot made it) whose week ended more than this many days ago is not mailed
 * even when this cron has not seen it before: a forty-day-old digest is not news (#1253).
 */
export const WEEKLY_MAX_AGE_DAYS = 28;
/** Alert when someone subscribes and the newest weekly report ended this many days ago or more (#1250). */
export const WEEKLY_ALERT_DAYS = 9;
/** An issue still sending after this long (the daily cap kept it waiting) is closed: late mail is worse than none. */
export const EXPIRE_AFTER_DAYS = 7;
/** Entries listed per section; a longer week points at the site. */
export const MAX_ITEMS = 20;
/**
 * Per cron run (every 10 minutes): at most `batch` mails, `pauseMs` between two. Per UTC day: at most `dailyMax`
 * subscription mails, because the login mail shares the provider's daily quota.
 */
export const MAIL_LIMITS = { batch: 20, pauseMs: 600, dailyMax: 50 } as const;
export type MailLimits = { batch: number; pauseMs: number; dailyMax: number };

const KIND_NAME: Record<MailKind, string> = { weekly: '每周一封夹夹周报', release: '新版本公告' };
const HERO_COPY: Record<MailKind, { title: string; subtitle: string }> = {
  weekly: { title: '夹夹周报', subtitle: '本周公开的新答案和更新。' },
  release: { title: '夹夹更新啦', subtitle: '新版本公告。' },
};

// ── switches ──

export async function readSubscriptions(sql: SqlDb, userId: string): Promise<Subscriptions> {
  const rows = await sql.prepare('SELECT kind, enabled FROM mail_subscriptions WHERE user_id=?').bind(userId).all<{ kind: string; enabled: number }>();
  const out: Subscriptions = { weekly: false, release: false };
  for (const r of rows) if (isMailKind(r.kind)) out[r.kind] = r.enabled === 1;
  return out;
}

export async function setSubscriptions(sql: SqlDb, userId: string, changes: Partial<Subscriptions>, at = new Date().toISOString()): Promise<void> {
  const statements = MAIL_KINDS.filter(k => typeof changes[k] === 'boolean').map(k => sql.prepare(
    'INSERT INTO mail_subscriptions(user_id,kind,enabled,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id,kind) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at',
  ).bind(userId, k, changes[k] ? 1 : 0, at));
  if (statements.length) await sql.batch(statements);
}

// ── unsubscribe links ──

/**
 * A keyed hash of the account id and the kind: it turns off that one account's one kind of mail and nothing else,
 * needs no login and says nothing about other accounts. Same construction as LoginService.keyedHash('mail-unsubscribe',
 * `${kind}:${userId}`), with the same ACCOUNT_SECRET; rotating the secret invalidates the links in mail already sent.
 */
export function unsubscribeToken(secret: string, userId: string, kind: MailKind): string {
  return crypto.createHmac('sha256', secret).update(`ext:mail-unsubscribe\0${kind}:${userId}`).digest('hex');
}

const USER_ID = /^[\w-]{1,64}$/, TOKEN = /^[a-f0-9]{64}$/;
export function validUnsubscribe(secret: string, userId: unknown, kind: unknown, token: unknown): boolean {
  if (typeof userId !== 'string' || !USER_ID.test(userId) || !isMailKind(kind) || typeof token !== 'string' || !TOKEN.test(token)) return false;
  return crypto.timingSafeEqual(Buffer.from(unsubscribeToken(secret, userId, kind)), Buffer.from(token));
}

/** The page link goes in the body (the reader confirms there: mail scanners open links too). The API link is the
 * List-Unsubscribe one-click target (RFC 8058) that mail clients POST to. */
export function unsubscribeLinks(site: string, userId: string, kind: MailKind, token: string) {
  const query = new URLSearchParams({ u: userId, k: kind, t: token }).toString();
  return { page: `${new URL(UNSUBSCRIBE_PAGE, site).href}#${query}`, oneClick: `${new URL(UNSUBSCRIBE_PATH, site).href}?${query}` };
}

// ── content ──

/**
 * The shared part of one issue's mail. `html` is the card body only (entries or release notes);
 * personalMessage wraps it in the shared shell and that account's unsubscribe footer (#1649).
 */
export interface MailContent { subject: string; text: string; html: string }
export interface WeeklyReport { id: string; from: string; to: string }
export interface MailEntry { id: string; title: string; conclusion: string; path: string; createdAt: string; updatedAt: string }
export interface ReleaseNote { version: string; name: string; date?: string; anchor: string; body: string; html: string }

const cut = (s: string, n: number) => { const c = [...s.replace(/\s+/g, ' ').trim()]; return c.length > n ? `${c.slice(0, n).join('')}…` : c.join(''); };
const monthDay = (d: string) => `${Number(d.slice(5, 7))} 月 ${Number(d.slice(8, 10))} 日`;

/** The calendar day of an instant in a zone (the report calendar), as YYYY-MM-DD. */
export function dayIn(t: string | number, zone: string): string {
  const d = new Date(t);
  return Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(d) : '';
}
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Entries created within the report's days, and entries updated (not created) within them, newest first. */
export function weekEntries<E extends MailEntry>(entries: readonly E[], report: Pick<WeeklyReport, 'from' | 'to'>, zone: string) {
  const inWeek = (t: string) => { const d = dayIn(t, zone); return d >= report.from && d <= report.to; };
  const newest = (a: E, b: E) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
  return {
    created: entries.filter(e => inWeek(e.createdAt)).sort(newest),
    updated: entries.filter(e => !inWeek(e.createdAt) && inWeek(e.updatedAt)).sort(newest),
  };
}

/** Undefined when the week added and changed nothing: no mail is better than an empty one. */
export function weeklyContent(entries: readonly MailEntry[], report: WeeklyReport, site: string, zone: string): MailContent | undefined {
  const { created, updated } = weekEntries(entries, report, zone);
  if (!created.length && !updated.length) return undefined;
  const item = (e: MailEntry) => ({ title: cut(e.title, 80), conclusion: cut(e.conclusion, 120), url: new URL(e.path.replace(/^\/+/, ''), site).href });
  const sections = ([['本周新增', created], ['本周更新', updated]] as const).filter(([, list]) => list.length)
    .map(([title, list]) => ({ title, items: list.slice(0, MAX_ITEMS).map(item), more: list.length > MAX_ITEMS }));
  const reportUrl = new URL('reports', site); reportUrl.searchParams.set('id', report.id);
  const head = `这周夹夹新增 ${created.length} 条答案，更新 ${updated.length} 条。`;
  const text = [
    head, '',
    ...sections.flatMap(s => [s.title, ...s.items.flatMap(i => [`· ${i.title}`, `  ${i.conclusion}`, `  ${i.url}`]), ...(s.more ? ['  还有更多，见完整周报。'] : []), '']),
    `完整周报：${reportUrl.href}`,
  ].join('\n');
  const html = [
    mailHeading(`${monthDay(report.from)} 至 ${monthDay(report.to)}`),
    mailParagraph(head, 'margin-bottom:28px;'),
    ...sections.map(s => sectionHtml(s.title, s.items, s.more)),
    mailButton(reportUrl.href, '看完整周报&nbsp;&rarr;'),
  ].join('\n');
  return { subject: `夹夹周报 · ${monthDay(report.from)} 至 ${monthDay(report.to)}`, text, html };
}

function entryCard(item: { title: string; conclusion: string; url: string }): string {
  const href = safeUrl(item.url);
  const title = href
    ? `<a href="${escapeHtml(href)}" class="jj-link" style="color:${mailColors.ink};font-weight:700;text-decoration:none;font-family:${MAIL_SANS};font-size:15px;line-height:22px;">${escapeHtml(item.title)}</a>`
    : `<span class="jj-ink" style="font-family:${MAIL_SANS};font-size:15px;line-height:22px;font-weight:700;color:${mailColors.ink};">${escapeHtml(item.title)}</span>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 10px;">
            <tr><td class="jj-item" style="background:${mailColors.page};border:1.5px solid ${mailColors.border};border-radius:16px;padding:14px 16px;">
              ${title}
              ${mailParagraph(escapeHtml(item.conclusion), 'margin-top:6px;font-size:13px;line-height:20px;')}
            </td></tr>
          </table>`;
}

function sectionHtml(title: string, items: { title: string; conclusion: string; url: string }[], more: boolean): string {
  const moreLine = more ? `\n          ${mailParagraph('还有更多，见完整周报。', 'margin:4px 0 16px;font-size:13px;line-height:20px;')}` : '';
  return `<h2 class="jj-ink" style="margin:8px 0 12px;font-family:${MAIL_HEADING};font-size:16px;line-height:24px;font-weight:700;color:${mailColors.ink};">${escapeHtml(title)}</h2>
          ${items.map(entryCard).join('\n')}${moreLine}`;
}

const releaseTag = (style: string, cls?: string) => `${cls ? `class="${cls}" ` : ''}style="${style}"`;
const RELEASE_TAGS: Record<string, string> = {
  h1: releaseTag(`margin:20px 0 8px;font-family:${MAIL_HEADING};font-size:20px;line-height:28px;font-weight:700;color:${mailColors.ink};`, 'jj-ink'),
  h2: releaseTag(`margin:20px 0 8px;font-family:${MAIL_HEADING};font-size:18px;line-height:26px;font-weight:700;color:${mailColors.ink};`, 'jj-ink'),
  h3: releaseTag(`margin:16px 0 8px;font-family:${MAIL_HEADING};font-size:16px;line-height:24px;font-weight:700;color:${mailColors.ink};`, 'jj-ink'),
  p: releaseTag(`margin:0 0 12px;font-family:${MAIL_SANS};font-size:15px;line-height:24px;color:${mailColors.muted};`, 'jj-muted'),
  ul: releaseTag(`margin:0 0 16px;padding:0 0 0 22px;font-family:${MAIL_SANS};`),
  ol: releaseTag(`margin:0 0 16px;padding:0 0 0 22px;font-family:${MAIL_SANS};`),
  li: releaseTag(`margin:0 0 8px;font-family:${MAIL_SANS};font-size:15px;line-height:24px;color:${mailColors.muted};`, 'jj-muted'),
  a: releaseTag(`color:${mailColors.ink};font-weight:700;text-decoration:underline;`, 'jj-link'),
  code: releaseTag(`font-family:${MAIL_MONO};font-size:13px;background:${mailColors.cream};padding:1px 6px;border-radius:6px;color:${mailColors.ink};`, 'jj-ink jj-codebox'),
  strong: releaseTag(`font-weight:700;color:${mailColors.ink};`, 'jj-ink'),
  em: releaseTag('font-style:italic;'),
  blockquote: releaseTag(`margin:0 0 12px;padding-left:12px;border-left:3px solid ${mailColors.border};color:${mailColors.muted};`, 'jj-muted'),
  pre: releaseTag(`margin:0 0 12px;padding:12px 14px;background:${mailColors.cream};border-radius:12px;overflow:auto;font-family:${MAIL_MONO};font-size:13px;line-height:20px;color:${mailColors.ink};`, 'jj-codebox jj-ink'),
};
RELEASE_TAGS.h4 = RELEASE_TAGS.h3;
RELEASE_TAGS.h5 = RELEASE_TAGS.h3;
RELEASE_TAGS.h6 = RELEASE_TAGS.h3;

/** The 更新公告 page already escaped this HTML. Add inline styles so a mail client can read it, including in the dark. */
function styleReleaseHtml(html: string): string {
  return html.replace(/<([a-zA-Z][a-zA-Z0-9]*)(\s[^<>]*?)?>/g, (full, tag: string, attrs: string | undefined) => {
    const extra = RELEASE_TAGS[tag.toLowerCase()];
    if (!extra || (attrs && /\s(?:style|class)\s*=/i.test(attrs))) return full;
    return `<${tag} ${extra}${attrs ?? ''}>`;
  });
}

/**
 * The release notes as the site's 更新公告 page shows them: the same release-notes/v<版本>.md body (the text part),
 * and the HTML the build rendered with the page's rules (dashboard-ui/release-notes.ts). Site-relative links in that
 * HTML become absolute, since a mail has no site to be relative to.
 */
export function releaseContent(release: ReleaseNote, site: string): MailContent {
  const page = `${new URL('updates', site).href}#${release.anchor}`;
  const title = release.name || release.version;
  const origin = new URL(site).origin;
  const notes = styleReleaseHtml(release.html.replace(/ href="\/(?!\/)/g, ` href="${origin}/`));
  const dated = release.date && /^\d{4}-\d{2}-\d{2}$/.test(release.date)
    ? `${release.date.slice(0, 4)} 年 ${Number(release.date.slice(5, 7))} 月 ${Number(release.date.slice(8, 10))} 日发布。`
    : '这一版的更新说明如下。';
  return {
    subject: `夹夹更新公告：${title}`,
    text: `${title}\n\n${release.body.trim()}\n\n在网站上看：${page}`,
    html: [mailHeading(title), mailParagraph(dated, 'margin-bottom:28px;'), notes, mailButton(page, '在网站上看&nbsp;&rarr;')].join('\n'),
  };
}

/** One recipient's mail: the shared content inside the login-mail shell, plus that account's own unsubscribe link. Nothing else of theirs. */
export function personalMessage(to: string, content: MailContent, kind: MailKind, links: { page: string; oneClick: string }, staging: boolean): MailMessage {
  const why = `你收到这封邮件，是因为你在夹夹开启了「${KIND_NAME[kind]}」。`;
  const mark = staging ? '[测试] ' : '';
  let mascot: string | undefined;
  try { mascot = safeUrl(new URL(MAIL_MASCOT, `${new URL(links.page).origin}/`).href); } catch { mascot = undefined; }
  const hero = HERO_COPY[kind];
  const unsub = `<a class="jj-link" href="${escapeHtml(links.page)}" style="color:${mailColors.ink};font-weight:700;text-decoration:underline;">退订</a>`;
  const footerHtml = `${mailRule}
          ${mailParagraph(`${escapeHtml(why)}<br>${unsub}`, 'margin-top:20px;font-size:12px;line-height:20px;')}
          <p class="jj-ink" style="margin:8px 0 0;font-family:${MAIL_HEADING};font-size:15px;line-height:22px;font-weight:700;color:${mailColors.ink};">—— 夹夹</p>`;
  return {
    to,
    subject: `${mark}${content.subject}`,
    text: `${content.text}\n\n${why}\n不想再收这种邮件：${links.page}`,
    html: renderMailDocument({
      title: `${mark}${content.subject}`,
      preheader: `${mark}${escapeHtml(content.subject)}`,
      heroHtml: mailHero(mascot, staging, hero.title, hero.subtitle),
      bodyHtml: content.html,
      footerHtml,
      extraCss: SUBSCRIPTION_MAIL_CSS,
    }),
    headers: { 'List-Unsubscribe': `<${links.oneClick}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}

// ── sending ──

export interface MailRunDeps {
  sql: SqlDb;
  send: (message: MailMessage) => Promise<SendResult>;
  secret: string;
  /** https://<site>/ */
  site: string;
  /** Marks the subject as a test (#283). */
  staging: boolean;
  /** Who may receive mail at all. Staging passes its test accounts only (ADMIN_EMAILS); production passes nothing. */
  allow?: (email: string) => boolean;
  /** The newest public weekly report and the entries visible to a visitor, or null. */
  weekly: () => Promise<{
    report: WeeklyReport; entries: readonly MailEntry[];
    /** When the report went public (ISO), if the store knows. */
    publishedAt?: string;
    /** The `to` day of the report before this one: a gap between the two means weeks were never published. */
    previousTo?: string;
  } | null>;
  /** The newest release bundled into this deployment, or null. */
  release: () => Promise<ReleaseNote | null>;
  zone: string;
  /** Days after publishing a weekly report is still mailed (default WEEKLY_GRACE_DAYS). */
  weeklyGraceDays?: number;
  /** Days without a new weekly report, with subscribers, before an alert (default WEEKLY_ALERT_DAYS). */
  weeklyAlertDays?: number;
  now?: () => number;
  limits?: Partial<MailLimits>;
  pause?: (ms: number) => Promise<void>;
}
export interface MailRunResult {
  opened: { kind: MailKind; issue: string; status: 'sending' | 'skipped'; reason?: string }[];
  sent: number;
  failed: number;
  /** Subscribers not allowed to receive mail here (staging's non-test accounts). */
  withheld: number;
  done: string[];
  /** Why this run stopped before every open issue was finished. */
  stopped?: 'batch' | 'daily';
  /** Weekly mail that has subscribers but is not getting issues (#1250). Counts and days only. */
  alerts: MailAlert[];
}
export type MailAlert =
  | { reason: 'no_new_issue'; subscribers: number; reportTo: string; daysSince: number }
  | { reason: 'skipped_issue'; issue: string; why: string; subscribers: number }
  | { reason: 'gap'; subscribers: number; missingDays: number; from: string; previousTo: string };

const PAGE = 50;

/**
 * Starts an issue once: INSERT … ON CONFLICT DO NOTHING, so two runs at the same time cannot both start it, and a
 * version or report already seen (sent, skipped, or rolled back to) is never started again.
 */
async function openIssue(sql: SqlDb, kind: MailKind, issue: string, at: string, decide: () => { content: MailContent } | { reason: string }, out: MailRunResult) {
  if (await sql.prepare('SELECT 1 AS x FROM mail_issues WHERE kind=? AND issue=?').bind(kind, issue).first()) return;
  const d = decide();
  const status = 'content' in d ? 'sending' : 'skipped';
  const r = await sql.prepare(`INSERT INTO mail_issues(kind,issue,status,reason,content,created_at,finished_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
    .bind(kind, issue, status, 'reason' in d ? d.reason : null, 'content' in d ? JSON.stringify(d.content) : null, at, status === 'skipped' ? at : null).run();
  if (r.changes === 1) out.opened.push({ kind, issue, status, ...('reason' in d ? { reason: d.reason } : {}) });
}

/** Someone subscribed, yet weekly mail is not flowing: no report for days, a week never published, or one skipped. */
async function weeklyAlerts(deps: MailRunDeps, weekly: NonNullable<Awaited<ReturnType<MailRunDeps['weekly']>>>, out: MailRunResult) {
  const { sql, zone } = deps;
  const subscribers = (await sql.prepare(`SELECT count(*) AS n FROM mail_subscriptions s JOIN users u ON u.id = s.user_id
    WHERE s.kind = 'weekly' AND s.enabled = 1 AND u.status = 'active'`).first<{ n: number }>())?.n ?? 0;
  if (!subscribers) return;
  const today = dayIn((deps.now ?? Date.now)(), zone);
  const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400_000);
  const alertAfter = deps.weeklyAlertDays ?? WEEKLY_ALERT_DAYS;
  const { to, from } = weekly.report;
  if (days(to, today) >= alertAfter) out.alerts.push({ reason: 'no_new_issue', subscribers, reportTo: to, daysSince: days(to, today) });
  const row = await sql.prepare("SELECT status, reason FROM mail_issues WHERE kind='weekly' AND issue=?").bind(weekly.report.id).first<{ status: string; reason: string | null }>();
  // The gap is about weeks nobody got. Once the late issue itself has been mailed, the alert has done its job (#1253).
  if (weekly.previousTo && days(weekly.previousTo, from) > 1 && row?.status !== 'done') out.alerts.push({ reason: 'gap', subscribers, missingDays: days(weekly.previousTo, from) - 1, from, previousTo: weekly.previousTo });
  // A quiet week (nothing new) is expected, not a fault (#1253).
  if (row?.status === 'skipped' && row.reason !== 'empty') out.alerts.push({ reason: 'skipped_issue', issue: weekly.report.id, why: row.reason ?? '', subscribers });
}

const validContent = (raw: unknown): raw is MailContent => !!raw && typeof raw === 'object'
  && ['subject', 'text', 'html'].every(k => typeof (raw as Record<string, unknown>)[k] === 'string');

/**
 * One cron run. Starts the newest weekly report and the newest release as issues when they are new and recent, then
 * mails open issues to subscribers who have no delivery row for them yet, within this run's and today's budget.
 * A delivery row is claimed as 'sending' before the provider is called, and only while the subscription is still on,
 * so each issue reaches an account at most once, across restarts and overlapping runs. A crash or a refusal after the
 * claim leaves that account without this issue: missing one mail is better than getting it twice.
 */
export async function runSubscriptionMail(deps: MailRunDeps): Promise<MailRunResult> {
  const { sql, zone } = deps;
  const now = deps.now ?? Date.now, limits = { ...MAIL_LIMITS, ...deps.limits };
  const pause = deps.pause ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
  const out: MailRunResult = { opened: [], sent: 0, failed: 0, withheld: 0, done: [], alerts: [] };
  const iso = () => new Date(now()).toISOString();
  const oldest = addDays(dayIn(now(), zone), -STALE_AFTER_DAYS);

  const weekly = await deps.weekly();
  if (weekly) {
    const grace = deps.weeklyGraceDays ?? WEEKLY_GRACE_DAYS;
    const seenBefore = !!(await sql.prepare("SELECT 1 AS x FROM mail_issues WHERE kind='weekly'").first());
    await openIssue(sql, 'weekly', weekly.report.id, iso(), () => {
      // Late is fine: a week that ended long ago is mailed if the report only just went public (#1250). Only the very
      // first report this cron meets, with no publish time, is judged by its week, so turning the switch on sends no old report.
      const published = weekly.publishedAt ? Date.parse(weekly.publishedAt) : NaN;
      if (Number.isFinite(published)) { if (published < now() - grace * 86400_000) return { reason: 'stale' }; }
      else if (!seenBefore ? weekly.report.to < oldest : weekly.report.to < addDays(dayIn(now(), zone), -WEEKLY_MAX_AGE_DAYS)) return { reason: 'stale' };
      const content = weeklyContent(weekly.entries, weekly.report, deps.site, zone);
      return content ? { content } : { reason: 'empty' };
    }, out);
    await weeklyAlerts(deps, weekly, out);
  }
  const release = await deps.release();
  if (release) await openIssue(sql, 'release', release.version, iso(), () => {
    if (!release.date) return { reason: 'no_date' };
    if (release.date < oldest) return { reason: 'stale' };
    return { content: releaseContent(release, deps.site) };
  }, out);

  const open = await sql.prepare("SELECT kind, issue, content, created_at FROM mail_issues WHERE status='sending' ORDER BY created_at, kind, issue LIMIT 5")
    .all<{ kind: string; issue: string; content: string | null; created_at: string }>();
  const today = `${iso().slice(0, 10)}T00:00:00.000Z`;
  const usedToday = (await sql.prepare('SELECT count(*) AS n FROM mail_deliveries WHERE at >= ?').bind(today).first<{ n: number }>())?.n ?? 0;
  let budget = Math.min(limits.batch, Math.max(0, limits.dailyMax - usedToday));
  let attempted = 0;
  const finish = async (kind: string, issue: string, reason: string | null) => {
    await sql.prepare("UPDATE mail_issues SET status='done', reason=?, finished_at=? WHERE kind=? AND issue=? AND status='sending'").bind(reason, iso(), kind, issue).run();
    out.done.push(`${kind}:${issue}`);
  };

  for (const row of open) {
    let content: unknown;
    try { content = row.content ? JSON.parse(row.content) : undefined; } catch { content = undefined; }
    if (!isMailKind(row.kind) || !validContent(content)) { await finish(row.kind, row.issue, 'invalid'); continue; }
    if (Date.parse(row.created_at) < now() - EXPIRE_AFTER_DAYS * 86400_000) { await finish(row.kind, row.issue, 'expired'); continue; }
    const kind = row.kind;
    let complete = false;
    for (let after = ''; ;) {
      const page = await sql.prepare(`SELECT s.user_id AS id, u.email AS email FROM mail_subscriptions s JOIN users u ON u.id = s.user_id
        WHERE s.kind = ? AND s.enabled = 1 AND s.user_id > ? AND u.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM mail_deliveries d WHERE d.kind = s.kind AND d.issue = ? AND d.user_id = s.user_id)
        ORDER BY s.user_id LIMIT ?`).bind(kind, after, row.issue, PAGE).all<{ id: string; email: string }>();
      let early = false;
      for (const r of page) {
        if (budget <= 0) { early = true; break; }
        after = r.id;
        if (deps.allow && !deps.allow(r.email)) { out.withheld++; continue; }
        const claim = await sql.prepare(`INSERT INTO mail_deliveries(kind,issue,user_id,status,at) SELECT ?, ?, ?, 'sending', ?
          WHERE EXISTS (SELECT 1 FROM mail_subscriptions WHERE user_id = ? AND kind = ? AND enabled = 1) ON CONFLICT DO NOTHING`)
          .bind(kind, row.issue, r.id, iso(), r.id, kind).run();
        if (claim.changes !== 1) continue;
        budget--;
        if (attempted++ > 0 && limits.pauseMs > 0) await pause(limits.pauseMs);
        let accepted = false;
        try {
          const links = unsubscribeLinks(deps.site, r.id, kind, unsubscribeToken(deps.secret, r.id, kind));
          accepted = (await deps.send(personalMessage(r.email, content, kind, links, deps.staging))).accepted;
        } catch { accepted = false; }
        await sql.prepare('UPDATE mail_deliveries SET status=?, at=? WHERE kind=? AND issue=? AND user_id=?').bind(accepted ? 'sent' : 'failed', iso(), kind, row.issue, r.id).run();
        if (accepted) out.sent++; else out.failed++;
      }
      if (early) break;
      if (page.length < PAGE) { complete = true; break; }
    }
    if (complete) await finish(kind, row.issue, null);
    else { out.stopped = usedToday + attempted >= limits.dailyMax ? 'daily' : 'batch'; break; }
  }
  return out;
}
