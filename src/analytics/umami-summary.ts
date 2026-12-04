import { looksPrivate } from '../knowledge-gaps.js';
import { SNAPSHOT_BASIS_VERSION, type AnalyticsSnapshotRow } from './snapshot.js';

/**
 * 网站使用记录的每日核心数和每周汇总（#438）。
 *
 * 只读 umami：登录只读账号，列出时间段内的页面访问和自定义事件，再逐条取事件字段，逐个会话取
 * distinctId（登录后 identify 的账号 id）。汇总只给维护者，不出现在公开页面。输出里没有 QQ 号、
 * 邮箱和账号 id；搜索词去掉带 @ 或 5 位以上连续数字的那些。
 */

export const PRODUCTION_WEBSITE_ID = ''; // configure UMAMI_WEBSITE_ID via environment variable
export const REPORT_TIME_ZONE = 'Australia/Melbourne'; // 和每晚日报同一个时区

export type Period = 'day' | 'week';
export type Props = Record<string, string | number | boolean>;

/** One row of GET /api/websites/:id/events. */
export interface UmamiEvent {
  id: string;
  sessionId: string;
  createdAt: string;
  eventType: number;
  eventName?: string | null;
  urlPath?: string | null;
  urlQuery?: string | null;
  referrerDomain?: string | null;
  hasData?: boolean | null;
}

/** One property of GET /api/websites/:id/event-data/:eventId. */
export interface UmamiEventProperty {
  dataKey: string;
  stringValue?: string | null;
  numberValue?: number | string | null;
  dataType?: number;
}

export interface UmamiSource {
  events(startAt: number, endAt: number): Promise<UmamiEvent[]>;
  eventData(eventId: string): Promise<UmamiEventProperty[]>;
  distinctId(sessionId: string): Promise<string | null>;
}

export interface Row {
  at: number;
  sessionId: string;
  visitor: string;
  account: boolean;
  view: boolean;
  name: string;
  path: string;
  query: string;
  referrer: string;
  props: Props;
}

const PAGE_VIEW = 1;
const CUSTOM_EVENT = 2;
const PAGE_SIZE = 200;
const CONCURRENCY = 6;

export class MissingCredentials extends Error {}

/** UMAMI_URL, UMAMI_USERNAME, UMAMI_PASSWORD and UMAMI_WEBSITE_ID are required; nothing is summarised without them. */
export function umamiConfig(env: Record<string, string | undefined>) {
  const missing = ['UMAMI_URL', 'UMAMI_USERNAME', 'UMAMI_PASSWORD'].filter((k) => !env[k]?.trim());
  if (missing.length) throw new MissingCredentials(`缺少 ${missing.join('、')}，不出汇总。请配置 UMAMI_URL、UMAMI_USERNAME、UMAMI_PASSWORD（Umami 只读账号，见 .agents/skills/external-boundaries/SKILL.md）。`);
  let base: URL;
  try { base = new URL(env.UMAMI_URL!.trim()); } catch { throw new MissingCredentials('UMAMI_URL 不是合法地址'); }
  if (base.protocol !== 'https:' && base.hostname !== '127.0.0.1' && base.hostname !== 'localhost') throw new MissingCredentials('UMAMI_URL 必须是 https');
  const websiteId = env.UMAMI_WEBSITE_ID?.trim() || PRODUCTION_WEBSITE_ID;
  if (!websiteId) throw new MissingCredentials('缺少 UMAMI_WEBSITE_ID，不出汇总。需要 umami 站点 ID（见 .agents/skills/external-boundaries/SKILL.md）。');
  return {
    base: base.href.replace(/\/+$/, ''),
    username: env.UMAMI_USERNAME!.trim(),
    password: env.UMAMI_PASSWORD!,
    websiteId,
  };
}

export async function umamiSource(config: ReturnType<typeof umamiConfig>, fetchImpl: typeof fetch = fetch): Promise<UmamiSource> {
  const login = await fetchImpl(`${config.base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: config.username, password: config.password }),
  });
  if (!login.ok) throw new Error(`umami 登录失败：HTTP ${login.status}`);
  const { token } = await login.json() as { token?: string };
  if (!token) throw new Error('umami 登录没有返回 token（只读账号不要开两步验证）');
  const site = `${config.base}/api/websites/${encodeURIComponent(config.websiteId)}`;
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetchImpl(`${site}${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
    if (!res.ok) throw new Error(`umami ${path.split('?')[0]}：HTTP ${res.status}`);
    return await res.json() as T;
  };
  return {
    async events(startAt, endAt) {
      const out: UmamiEvent[] = [];
      for (let page = 1; ; page++) {
        const body = await get<{ data: UmamiEvent[]; count: number }>(`/events?startAt=${startAt}&endAt=${endAt}&page=${page}&pageSize=${PAGE_SIZE}`);
        out.push(...body.data);
        if (!body.data.length || out.length >= body.count) return out;
      }
    },
    eventData: (eventId) => get<UmamiEventProperty[]>(`/event-data/${encodeURIComponent(eventId)}`),
    async distinctId(sessionId) {
      const s = await get<{ distinctId?: string | null }>(`/sessions/${encodeURIComponent(sessionId)}`);
      return s.distinctId || null;
    },
  };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

export function propsOf(list: UmamiEventProperty[]): Props {
  const props: Props = {};
  for (const p of list) {
    if (p.dataType === 2) props[p.dataKey] = Number(p.numberValue ?? p.stringValue);
    else if (p.dataType === 3) props[p.dataKey] = String(p.stringValue ?? p.numberValue) === 'true';
    else props[p.dataKey] = String(p.stringValue ?? p.numberValue ?? '');
  }
  return props;
}

/** Page views and custom events in [startAt, endAt), with their fields and the visitor they belong to. */
export async function collectRows(source: UmamiSource, startAt: number, endAt: number): Promise<Row[]> {
  const events = (await source.events(startAt, endAt)).filter((e) => e.eventType === PAGE_VIEW || e.eventType === CUSTOM_EVENT);
  const withData = events.filter((e) => e.eventType === CUSTOM_EVENT && e.hasData !== false);
  const data = new Map<string, Props>();
  await mapLimit(withData, CONCURRENCY, async (e) => { data.set(e.id, propsOf(await source.eventData(e.id))); });
  const sessions = [...new Set(events.map((e) => e.sessionId))];
  const ids = new Map<string, string | null>();
  await mapLimit(sessions, CONCURRENCY, async (s) => { ids.set(s, await source.distinctId(s)); });
  return events.map((e) => {
    const account = ids.get(e.sessionId);
    return {
      at: Date.parse(e.createdAt),
      sessionId: e.sessionId,
      visitor: account ? `u:${account}` : `s:${e.sessionId}`,
      account: !!account,
      view: e.eventType === PAGE_VIEW,
      name: e.eventType === PAGE_VIEW ? '' : e.eventName ?? '',
      path: e.urlPath ?? '',
      query: e.urlQuery ?? '',
      referrer: (e.referrerDomain ?? '').toLowerCase().replace(/^www\./, ''),
      props: data.get(e.id) ?? {},
    };
  }).sort((a, b) => a.at - b.at);
}

// --- time ranges ---------------------------------------------------------------------------------

function offsetMs(t: number, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(t / 1000) * 1000;
}

/** UTC ms of 00:00 local time on `day` (YYYY-MM-DD) in `timeZone`. */
export function localMidnight(day: string, timeZone: string): number {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const first = guess - offsetMs(guess, timeZone);
  return guess - offsetMs(first, timeZone);
}

export function localDay(t: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * day: that local day, cut at `now` when it is today. week: Monday to Sunday containing `date`;
 * without `date`, the last complete week before `now`.
 */
export function reportRange(period: Period, now: number, timeZone: string, date?: string) {
  const today = localDay(now, timeZone);
  if (period === 'day') {
    const day = date ?? today;
    const startAt = localMidnight(day, timeZone);
    return { from: day, to: day, startAt, endAt: Math.min(localMidnight(addDays(day, 1), timeZone), now) };
  }
  const anchor = date ?? addDays(today, -7);
  const weekday = (new Date(`${anchor}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  const from = addDays(anchor, -weekday);
  const to = addDays(from, 6);
  return { from, to, startAt: localMidnight(from, timeZone), endAt: Math.min(localMidnight(addDays(to, 1), timeZone), now) };
}

/** Empty once `endAt` has reached the next Melbourne midnight after `to`. Otherwise the range was cut at collection time. */
export function snapshotNoteForRange(endAt: number, to: string, timeZone = REPORT_TIME_ZONE): string {
  return endAt >= localMidnight(addDays(to, 1), timeZone) ? '' : '截至采集时刻，区间还没结束';
}

// --- summary -------------------------------------------------------------------------------------

const SEARCH_ENGINES = ['google', 'bing', 'baidu', 'sogou', 'so.com', 'duckduckgo'];
const AI_SEARCH = ['chatgpt.com', 'perplexity.ai', 'kimi', 'doubao', 'yuanbao', 'metaso', 'chat.deepseek.com', 'copilot', 'gemini'];
const QQ = ['qq.com', 'qq'];
const DEFAULT_OWN_SITES = ['site.example'];

function configuredOwnSites(): string[] {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const raw = proc?.env?.UMAMI_DOMAINS;
  const fromEnv = raw ? raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : [];
  const pubUrl = proc?.env?.PUBLIC_SITE_URL;
  if (pubUrl) {
    try { fromEnv.push(new URL(pubUrl).hostname.toLowerCase()); } catch { /* ignore invalid PUBLIC_SITE_URL */ }
  }
  return fromEnv.length ? [...new Set(fromEnv)] : DEFAULT_OWN_SITES;
}

export type SourceKind = '搜索引擎' | 'AI 搜索' | 'QQ' | '其他外链' | '直接';

function domainMatches(domain: string, needle: string): boolean {
  if (needle.includes('.')) return domain === needle || domain.endsWith(`.${needle}`);
  return domain.split('.').includes(needle);
}

/** utm_source wins over the referrer domain (#792). Own-site and empty referrers are direct. */
export function sourceKind(referrer: string, query: string): SourceKind {
  const utm = new URLSearchParams(query.replace(/^\?/, '')).get('utm_source')?.trim().toLowerCase();
  const domain = utm || referrer;
  if (!domain || configuredOwnSites().some((d) => domainMatches(domain, d))) return '直接';
  if (AI_SEARCH.some((d) => domainMatches(domain, d))) return 'AI 搜索';
  if (SEARCH_ENGINES.some((d) => domainMatches(domain, d))) return '搜索引擎';
  if (QQ.some((d) => domainMatches(domain, d))) return 'QQ';
  return '其他外链';
}

/**
 * Search words that may carry an identifier are dropped (same rule as the knowledge-gap page, `looksPrivate`: NFKC,
 * full-width and Chinese digits, separators removed, phone/QQ/email/at-dot/微信号/wxid); the rest is trimmed and shortened.
 */
export function redactTerm(q: unknown): string | null {
  if (typeof q !== 'string') return null;
  const term = q.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!term || looksPrivate(term)) return null;
  return [...term].slice(0, 40).join('');
}

/** Titles keep their words. An email-shaped piece or a run of 5+ digits is replaced, then the title is shortened. */
export function redactTitle(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[^\s@＠]+[@＠][^\s@＠]+/g, '[已隐藏]').replace(/[0-9０-９]{5,}/g, '[已隐藏]').replace(/\s+/g, ' ').trim();
  return [...cleaned].slice(0, 80).join('');
}

function askLimited(r: Row): boolean {
  return r.props.http_status === 429 || r.props.rate_limited === true;
}

/** step_name wins when it is set. A missing name falls back to the step number. */
function onboardingName(r: Row): string {
  const name = r.props.step_name;
  if (name === 'welcome' || name === 'first_question' || name === 'bind_qq') return name;
  if (typeof name === 'string' && name !== '') return '';
  if (r.props.step === 1) return 'welcome';
  if (r.props.step === 2) return 'first_question';
  if (r.props.step === 3) return 'bind_qq';
  return '';
}

function median(values: number[]): number | null {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
}

const rate = (part: number, whole: number) => whole ? Math.round((part / whole) * 1000) / 1000 : null;
const uniq = (rows: Row[]) => new Set(rows.map((r) => r.visitor)).size;

function top(counts: Map<string, number>, n: number) {
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([term, count]) => ({ term, count }));
}

export interface SummaryOptions {
  period: Period;
  from: string;
  to: string;
  excludeAccounts?: Iterable<string>;
}

/**
 * A visitor is an identified account id, else the umami session. Visitors with any is_admin=true event,
 * and accounts on the exclusion list, are taken out of every number, page views included.
 */
export function summarize(all: Row[], options: SummaryOptions) {
  const excluded = new Set([...options.excludeAccounts ?? []].map((id) => `u:${id}`));
  for (const r of all) if (r.props.is_admin === true) excluded.add(r.visitor);
  const excludedSessions = new Set<string>();
  for (const r of all) if (excluded.has(r.visitor)) excludedSessions.add(r.sessionId);
  const rows = all.filter((r) => !excluded.has(r.visitor));
  const ev = (name: string) => rows.filter((r) => !r.view && r.name === name);

  const opens = ev('内容详情页打开');
  const answers = ev('问夹夹回答成功');
  const useful = ev('content_feedback').filter((r) => r.props.vote === 'useful');
  const reach = new Set([...opens, ...answers].map((r) => r.visitor));

  const byType = new Map<string, Row[]>();
  for (const r of opens) {
    const t = String(r.props.type ?? '未知');
    byType.set(t, [...byType.get(t) ?? [], r]);
  }
  const topContent = new Map<string, { type: string; id: string; title: string; opens: number }>();
  for (const r of opens) {
    const key = `${r.props.type}\u0000${r.props.id}`;
    const cur = topContent.get(key) ?? { type: String(r.props.type ?? ''), id: String(r.props.id ?? ''), title: String(r.props.title ?? ''), opens: 0 };
    cur.opens++;
    topContent.set(key, cur);
  }

  const firstView = new Map<string, Row>();
  for (const r of rows) if (r.view && !firstView.has(r.sessionId)) firstView.set(r.sessionId, r);
  const sources: Record<SourceKind, number> = { 搜索引擎: 0, 'AI 搜索': 0, QQ: 0, 其他外链: 0, 直接: 0 };
  const referrers = new Map<string, number>();
  for (const r of firstView.values()) {
    const kind = sourceKind(r.referrer, r.query);
    sources[kind]++;
    if (kind !== '直接') referrers.set(r.referrer || '(utm)', (referrers.get(r.referrer || '(utm)') ?? 0) + 1);
  }

  const searches = ev('站内搜索');
  const zero = new Set(searches.filter((r) => r.props.empty === true || r.props.results === 0));
  const terms = new Map<string, number>();
  const zeroTerms = new Map<string, number>();
  let hidden = 0;
  for (const r of searches) {
    const t = redactTerm(r.props.q);
    if (!t) { hidden++; continue; }
    terms.set(t, (terms.get(t) ?? 0) + 1);
    if (zero.has(r)) zeroTerms.set(t, (zeroTerms.get(t) ?? 0) + 1);
  }

  const asks = ev('提问');
  const limitedAsks = asks.filter(askLimited);
  const questionTerms = new Map<string, number>();
  for (const r of asks) {
    const t = redactTerm(r.props.q);
    if (!t) continue;
    questionTerms.set(t, (questionTerms.get(t) ?? 0) + 1);
  }
  const pages = new Map<string, number>();
  for (const r of rows) {
    if (!r.view || !r.path || r.path === '/admin' || r.path.startsWith('/admin/')) continue;
    pages.set(r.path, (pages.get(r.path) ?? 0) + 1);
  }
  const entries = ev('问夹夹入口');
  const onboarding = ev('onboarding_step').filter((r) => r.props.action === 'complete');
  const onboardingCount = (name: string) => onboarding.filter((r) => onboardingName(r) === name).length;
  const tiers: Record<string, { questions: number; askers: number }> = {};
  for (const tier of new Set(asks.map((r) => String(r.props.tier ?? '未知')))) {
    const list = asks.filter((r) => String(r.props.tier ?? '未知') === tier);
    tiers[tier] = { questions: list.length, askers: uniq(list) };
  }

  const loginSuccess = ev('login_success');
  const funnelStep = (label: string, list: Row[]) => ({ step: label, visitors: uniq(list) });

  const feedback = new Map<string, { type: string; id: string; title: string; useful: number; notUseful: number; reasons: Record<string, number> }>();
  for (const r of ev('content_feedback')) {
    const key = `${r.props.type}\u0000${r.props.id}`;
    const cur = feedback.get(key) ?? { type: String(r.props.type ?? ''), id: String(r.props.id ?? ''), title: '', useful: 0, notUseful: 0, reasons: {} };
    if (typeof r.props.title === 'string' && r.props.title) cur.title = r.props.title;
    if (r.props.vote === 'useful') cur.useful++;
    if (r.props.vote === 'not_useful') {
      cur.notUseful++;
      const reason = String(r.props.reason ?? 'other');
      cur.reasons[reason] = (cur.reasons[reason] ?? 0) + 1;
    }
    feedback.set(key, cur);
  }
  const review = [...feedback.values()]
    .filter((f) => f.notUseful >= 2 || (f.reasons.outdated ?? 0) > 0)
    .sort((a, b) => b.notUseful - a.notUseful || a.id.localeCompare(b.id));

  return {
    period: options.period,
    from: options.from,
    to: options.to,
    timeZone: REPORT_TIME_ZONE,
    excludedVisitors: excluded.size,
    excludedSessions: excludedSessions.size,
    loginPageOpens: rows.filter((r) => r.view && r.path === '/login').length,
    onboarding: {
      welcome: onboardingCount('welcome'),
      firstQuestion: onboardingCount('first_question'),
      bindQq: onboardingCount('bind_qq'),
    },
    topQuestions: top(questionTerms, 10),
    topPages: top(pages, 10).map(({ term, count }) => ({ path: term, count })),
    northStar: {
      openedOrAnswered: reach.size,
      openedOrAnsweredAccounts: [...reach].filter((v) => v.startsWith('u:')).length,
      confirmedUseful: uniq(useful),
    },
    visitors: uniq(rows),
    pageViews: rows.filter((r) => r.view).length,
    content: {
      opens: opens.length,
      visitors: uniq(opens),
      byType: Object.fromEntries([...byType].map(([t, list]) => [t, { opens: list.length, visitors: uniq(list) }])),
      top: [...topContent.values()].sort((a, b) => b.opens - a.opens || a.id.localeCompare(b.id)).slice(0, 10),
    },
    sources: { sessions: firstView.size, byKind: sources, topReferrers: top(referrers, 10).map(({ term, count }) => ({ domain: term, sessions: count })) },
    search: {
      count: searches.length,
      zeroResults: zero.size,
      zeroRate: rate(zero.size, searches.length),
      topTerms: top(terms, 20),
      topZeroTerms: top(zeroTerms, 20),
      /** #1200: 周表用的全部零结果词（已脱敏）。不进日报和快照 json。 */
      zeroTerms: top(zeroTerms, 500),
      hiddenTerms: hidden,
    },
    ask: {
      questions: asks.length,
      askers: uniq(asks),
      byTier: tiers,
      answered: answers.length,
      successRate: rate(answers.length, asks.length),
      medianFirstTokenMs: median(answers.map((r) => Number(r.props.first_token_ms))),
      medianTotalMs: median(answers.map((r) => Number(r.props.total_ms))),
      rateLimited: limitedAsks.length,
      failures: Math.max(0, asks.length - answers.length - limitedAsks.length),
      emptyRetrieval: asks.filter((r) => !askLimited(r) && r.props.retrieved === 0).length,
      entryBottomRight: entries.filter((r) => r.props.entry === '右下角').length,
      entryTopBar: entries.filter((r) => r.props.entry === '顶栏').length,
      entryHome: entries.filter((r) => r.props.entry === '首页').length,
    },
    accounts: {
      signups: ev('注册').length,
      qqBinds: ev('QQ绑定').length,
      logins: loginSuccess.length,
      newUserLogins: loginSuccess.filter((r) => r.props.is_new_user === true).length,
    },
    funnels: {
      login: [
        funnelStep('login_cta_click', ev('login_cta_click')),
        funnelStep('打开 /login', rows.filter((r) => r.view && r.path === '/login')),
        funnelStep('login_success', loginSuccess),
        funnelStep('login_success（新用户）', loginSuccess.filter((r) => r.props.is_new_user === true)),
        funnelStep('onboarding_step 完成', ev('onboarding_step').filter((r) => r.props.action === 'complete')),
        funnelStep('QQ绑定', ev('QQ绑定')),
      ],
      ask: [
        funnelStep('问夹夹入口', ev('问夹夹入口')),
        funnelStep('提问', asks),
        funnelStep('问夹夹回答成功', answers),
        funnelStep('回答反馈', ev('回答反馈')),
      ],
    },
    review,
    notYetAvailable: ['账号回访和爬虫抓取：等 #796 合入后从后台接口读'],
  };
}

export type Summary = ReturnType<typeof summarize>;

const wholeOrNull = (n: number | null) => n === null ? null : Math.round(n);

/** One snapshot row. `day` is `from` (the Melbourne day, or Monday for a week). Metrics match the daily report. */
export function snapshotFromSummary(summary: Summary, input: { writtenAt: string; note: string }): AnalyticsSnapshotRow {
  const detail = {
    northStar: summary.northStar,
    funnel: summary.funnels,
    topQuestions: summary.topQuestions,
    topContent: summary.content.top.slice(0, 10).map((c) => ({ type: c.type, id: c.id, title: redactTitle(c.title), opens: c.opens })),
    topZeroTerms: summary.search.topZeroTerms.slice(0, 10),
    sources: { byKind: summary.sources.byKind, topReferrers: summary.sources.topReferrers },
    topPages: summary.topPages,
  };
  return {
    period: summary.period,
    day: summary.from,
    excluded_sessions: summary.excludedSessions,
    visitors: summary.visitors,
    pageviews: summary.pageViews,
    ask_questions: summary.ask.questions,
    ask_successes: summary.ask.answered,
    ask_failures: summary.ask.failures,
    ask_rate_limited: summary.ask.rateLimited,
    ask_first_token_ms_median: wholeOrNull(summary.ask.medianFirstTokenMs),
    ask_total_ms_median: wholeOrNull(summary.ask.medianTotalMs),
    ask_empty_retrieval: summary.ask.emptyRetrieval,
    ask_entry_bottom_right: summary.ask.entryBottomRight,
    ask_entry_top_bar: summary.ask.entryTopBar,
    ask_entry_home: summary.ask.entryHome,
    searches: summary.search.count,
    searches_zero_result: summary.search.zeroResults,
    login_page_opens: summary.loginPageOpens,
    login_successes: summary.accounts.logins,
    devices_registered: summary.accounts.signups,
    onboarding_welcome: summary.onboarding.welcome,
    onboarding_first_question: summary.onboarding.firstQuestion,
    onboarding_bind_qq: summary.onboarding.bindQq,
    basis_version: SNAPSHOT_BASIS_VERSION,
    note: input.note,
    json: JSON.stringify(detail),
    written_at: input.writtenAt,
  };
}

// --- text ----------------------------------------------------------------------------------------

const pct = (r: number | null) => r === null ? '—' : `${Math.round(r * 1000) / 10}%`;
const secs = (ms: number | null) => ms === null ? '—' : `${(ms / 1000).toFixed(1)} 秒`;

/** Daily: the core numbers for the nightly report. Weekly: everything, for the Notion page. */
export function renderMarkdown(s: Summary): string {
  const range = s.from === s.to ? s.from : `${s.from} 至 ${s.to}`;
  const lines = [
    `## 网站数据 ${range}（${s.period === 'day' ? '当天' : '周汇总'}，墨尔本时间，已排除管理员和测试账号）`,
    '',
    `- 北极星（打开或回答）：${s.northStar.openedOrAnswered} 人，其中登录账号 ${s.northStar.openedOrAnsweredAccounts}`,
    `- 北极星（确认有用）：${s.northStar.confirmedUseful} 人`,
    `- 访客 ${s.visitors}，页面访问 ${s.pageViews}，内容打开 ${s.content.opens} 次 / ${s.content.visitors} 人`,
    `- 站内搜索 ${s.search.count} 次，零结果率 ${pct(s.search.zeroRate)}`,
    `- 问夹夹：提问 ${s.ask.questions} 次 / ${s.ask.askers} 人，回答成功率 ${pct(s.ask.successRate)}，首字中位数 ${secs(s.ask.medianFirstTokenMs)}，完整回答中位数 ${secs(s.ask.medianTotalMs)}`,
    `- 注册 ${s.accounts.signups}，QQ 绑定 ${s.accounts.qqBinds}`,
  ];
  if (s.period === 'day') return lines.join('\n') + '\n';
  const table = (head: string[], body: (string | number)[][]) => [
    `| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`,
    ...body.map((row) => `| ${row.map((c) => String(c).replace(/\|/g, '\\|')).join(' | ')} |`),
  ];
  lines.push('', '### 内容页', '', ...table(['类型', '打开', '人数'], Object.entries(s.content.byType).map(([t, v]) => [t, v.opens, v.visitors])));
  if (s.content.top.length) lines.push('', '最常打开：', '', ...table(['类型', '标题', 'id', '打开'], s.content.top.map((c) => [c.type, c.title || '—', c.id, c.opens])));
  lines.push('', `### 来源（${s.sources.sessions} 个会话的第一次访问）`, '', ...table(['来源', '会话'], Object.entries(s.sources.byKind)));
  if (s.sources.topReferrers.length) lines.push('', ...table(['外链域名', '会话'], s.sources.topReferrers.map((r) => [r.domain, r.sessions])));
  lines.push('', '### 站内搜索', '', `${s.search.count} 次，零结果 ${s.search.zeroResults} 次（${pct(s.search.zeroRate)}）。带邮箱或长数字、没写进来的搜索 ${s.search.hiddenTerms} 次。`);
  if (s.search.topTerms.length) lines.push('', '前 20 个搜索词：', '', ...table(['搜索词', '次数'], s.search.topTerms.map((t) => [t.term, t.count])));
  if (s.search.topZeroTerms.length) lines.push('', '前 20 个零结果词：', '', ...table(['搜索词', '次数'], s.search.topZeroTerms.map((t) => [t.term, t.count])));
  lines.push('', '### 问夹夹', '', ...table(['分层', '提问', '人数'], Object.entries(s.ask.byTier).map(([t, v]) => [t, v.questions, v.askers])));
  lines.push('', `入口：首页 ${s.ask.entryHome} 次，右下角 ${s.ask.entryBottomRight} 次，顶栏 ${s.ask.entryTopBar} 次。`);
  lines.push('', '### 漏斗（每一步的去重人数，不要求按顺序走过上一步）', '');
  lines.push(...table(['登录', '人数'], s.funnels.login.map((f) => [f.step, f.visitors])), '');
  lines.push(...table(['问夹夹', '人数'], s.funnels.ask.map((f) => [f.step, f.visitors])));
  lines.push('', '### 待复查内容（没用 ≥ 2 次，或有人标了过时）', '');
  if (s.review.length) lines.push(...table(['类型', '标题', 'id', '没用', '过时', '没答到点上', '其他', '有用'], s.review.map((r) => [r.type, r.title || '—', r.id, r.notUseful, r.reasons.outdated ?? 0, r.reasons.off_target ?? 0, r.reasons.other ?? 0, r.useful])));
  else lines.push('没有。');
  lines.push('', '### 还没接上', '', ...s.notYetAvailable.map((n) => `- ${n}`));
  return lines.join('\n') + '\n';
}
