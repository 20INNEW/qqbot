import type { SqlDb } from '../db/sql.js';
import { addDays, usageDay, weekOf } from '../accounts/usage-stats.js';
import { looksPrivate } from '../knowledge-gaps.js';

/**
 * #1207: the weekly picks draft. Reads public_qa only, runs its text through the public nickname pass (`Present`), scores each
 * row with plain rules, redacts what is left and writes one structured draft per week to weekly_picks. No model,
 * no group message, nothing unpublished. No Node-only imports: the Worker loads this file.
 */

export const MIN_PICKS = 3;
export const MAX_PICKS = 7;
const TITLE_MAX = 60;
const SUMMARY_MAX = 160;
const SIMILAR = 0.5;

/** Swaps nicknames for the public pseudonyms, the same pass the public Q&A pages use. The caller builds it from the nickname tables. */
export type Present = (text: string) => string;

export interface PublicQaRow { id: string; question: string; answer: string; asked_on: string; url: string | null; visitor: number }
export interface Pick { title: string; summary: string; url: string; askedOn: string; score: number }
export interface WeeklyDraft {
  week: string; from: string; to: string; label: string;
  title: string; intro: string; items: Pick[];
}
/**
 * weekly_picks.status (0060). The generator only ever writes PENDING (待审); PUBLISHED (已发布) and WITHDRAWN (撤回) are set by
 * the admin publish/withdraw entry (#1211), and the public reader (#1211) reads PUBLISHED rows only.
 */
export const PICK_STATUS = ['pending', 'published', 'withdrawn'] as const;
export type PickStatus = (typeof PICK_STATUS)[number];

/** `enough` is false when fewer than MIN_PICKS rows survived: the draft holds what there is, nothing is padded. */
export interface WeeklyResult { status: 'pending'; enough: boolean; eligible: number; draft: WeeklyDraft }
/** `kept` is true when the week was already published and the run left it untouched. */
export type StoredResult = WeeklyResult & { kept: boolean };

/** Monday-start week of a Melbourne day: `week` is the Monday, `to` the Sunday. */
export function weekRange(day: string): { week: string; from: string; to: string; label: string } {
  const from = weekOf(day);
  const [y, m, d] = from.split('-').map(Number);
  // ISO week number: the week that holds this Monday's Thursday.
  const thursday = new Date(Date.UTC(y, m - 1, d + 3));
  const jan1 = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const number = Math.floor((thursday.getTime() - jan1) / 86_400_000 / 7) + 1;
  return { week: from, from, to: addDays(from, 6), label: `${thursday.getUTCFullYear()} 年第 ${number} 周` };
}

/** The week that ended before `at`, i.e. last week in Melbourne. */
export const previousWeek = (at: number): string => addDays(weekOf(usageDay(at)), -7);

export const validWeek = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && weekOf(value) === value && addDays(value, 0) === value;

// 。 is accepted as a dot: "name@host。com" is an address a reader can still decode.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:[.。][A-Za-z0-9-]+)*[.。][A-Za-z]{2,}/g;
// Zero-width and other invisible format characters can be slipped into an address to defeat a pattern.
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/g;
// Markdown left over once a summary is cut from an answer: list markers, headings, bold and code marks.
const LIST_MARK = /^[ \t]*(?:[-*+•·]|\d{1,3}[.、)）]|#{1,6})[ \t]+/gm;
const EMPHASIS = /\*\*|__|`+/g;
// "name at host dot com", "name (at) host (dot) com", with 。 as a dot. Applied after NFKC, so a full-width ＠ is already @.
const AT_DOT = /[A-Za-z0-9._+-]+\s*(?:[[(]\s*at\s*[\])]|\bat\b)\s*[A-Za-z0-9-]+(?:\s*(?:[[(]\s*dot\s*[\])]|\bdot\b|[.。])\s*[A-Za-z0-9-]+)+/gi;
const CQ = /\[CQ:[^\]]*\]/g;
const URL_TEXT = /https?:\/\/\S+/gi;
const MENTION = /@\S{1,24}/g;
// Five or more digits once spaces, hyphens, dots and the like between them are ignored (same rule as redactTerm, #1214).
// Digits written as Chinese numerals (一二三四五…, 幺 for 1 on a phone) count the same: five in a row are an id.
const DIGIT = '[\\d零〇一二三四五六七八九幺]';
const DIGIT_RUN = new RegExp(`${DIGIT}(?:[\\s.\\-_·•]*${DIGIT}){4,}`, 'g');
// A date or a year range is kept as written (2026-10-19, 2020-2024 年); digits glued to it still count as a run.
// Not kept when a cue sits right in front: 「QQ号 2020-2024」is a number, not a range (same line as #1255). The cue may be 企鹅 / 微信 /
// vx / wx / 电话 / 手机 as well, written with spaces between its letters (Q Q), and may be followed by brackets, a colon or 是 (#1257).
const CUE = '(?:q[\\s\\u200b-\\u200d]*q|企鹅|扣扣|q群|群号?|账号|帐号|uin|uid|号码?|微信号?|威信|薇信|vx|v信|wx|电话|手机号?)';
const CUE_GAP = '[\\s:：=是为（(【\\[「『〔<《]{0,6}';
// A cue followed by a number written with any separator, slash included (「QQ:2020/2024」): five digits behind a cue are an id (#1257).
const CUED_NUMBER = new RegExp(`${CUE}${CUE_GAP}\\d(?:[\\s\\-/\\\\.·_]*\\d){4,}`, 'gi');
const KEPT_DATE = new RegExp(`(?<!${CUE}${CUE_GAP})(?<!\\d)(?:\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|(?:19|20)\\d{2}-(?:19|20)\\d{2})(?!\\d)`, 'gi');
/** Applies fn to the stretches between kept dates only, so a date is never read as a long digit run. */
const apartFromDates = (text: string, fn: (rest: string) => string): string => {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(KEPT_DATE)) {
    out += fn(text.slice(last, m.index)) + m[0];
    last = m.index! + m[0].length;
  }
  return out + fn(text.slice(last));
};
const WECHAT = /(?:微信号?|威信|薇信|vx|v信|wx|weixin|wechat)\s*(?:号|id)?\s*[:：=是为]?\s*[A-Za-z][A-Za-z0-9_-]{5,19}/gi;
// A nickname given in the body: "昵称：某某", "我叫某某". The name token after the cue goes with it.
const NICKNAME = /(?:群?昵称|网名|花名|称呼|用户名|我的名字|我叫|叫我|名叫)\s*[:：=是为叫]?\s*[「“"'『]?[^\s,，。；;！!？?、」”"'』]{1,20}/g;
// Wording that only makes sense for a signed-in reader. A public page must not say it, so the whole sentence goes.
const LOGIN_ONLY = /登[录陆]后|登[录陆]以后|登[录陆]才能|登[录陆]可见|需要?登[录陆]|请先登[录陆]|登[录陆]账号|登入后|登[录陆]状态下|sign\s*in to|log\s*in to|after (?:logging|signing) in/i;
const SENTENCE = /[^。！？!?；;\n]+[。！？!?；;\n]*/g;
const SPACES = /\s+/g;

const dropLoginSentences = (text: string): string =>
  (text.match(SENTENCE) ?? []).filter((part) => !LOGIN_ONLY.test(part)).join('');

/**
 * Strips what must not reach a public draft: NFKC first (full-width digits and ＠ become ASCII), then CQ codes,
 * emails (also at/dot spellings), links, mentions, WeChat ids, nicknames given in the text, digit runs of five or more
 * (QQ and group ids, phone numbers, with or without separators) and sentences that need a login to make sense.
 */
export function redact(text: string): string {
  const plain = text.normalize('NFKC').replace(INVISIBLE, '').replace(LIST_MARK, '').replace(EMPHASIS, '');
  const cleaned = dropLoginSentences(plain).replace(CQ, ' ').replace(EMAIL, ' ').replace(AT_DOT, ' ').replace(URL_TEXT, ' ')
    .replace(WECHAT, ' ').replace(CUED_NUMBER, ' ').replace(NICKNAME, ' ').replace(MENTION, ' ');
  return apartFromDates(cleaned, (rest) => rest.replace(DIGIT_RUN, ' ')).replace(SPACES, ' ').trim();
}

const digitRun = (text: string): boolean => {
  let found = false;
  apartFromDates(text, (rest) => { found ||= new RegExp(`${DIGIT}{5}`).test(rest.replace(/[\s.\-_·•]/g, '')); return rest; });
  return found;
};

/** True when text still holds something a draft must not carry. Checked on every field before it is kept. */
export function leaks(text: string): boolean {
  const t = text.normalize('NFKC').replace(INVISIBLE, '');
  return /@|\[CQ:|https?:\/\//i.test(t) || digitRun(t) || LOGIN_ONLY.test(t)
    || new RegExp(CUED_NUMBER.source, 'i').test(t) || new RegExp(AT_DOT.source, 'i').test(t) || new RegExp(WECHAT.source, 'i').test(t) || new RegExp(NICKNAME.source).test(t);
}

const cut = (text: string, max: number): string => {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
};

const REFUSAL = /不知道|无法回答|没有相关|不清楚|抱歉|暂时不能/;

/** Plain rules, 0–100: a full answer, a clear question, a visitor's question, some structure; a refusal costs a lot. */
export function scoreRow(row: PublicQaRow): number {
  const q = Array.from(redact(row.question)).length;
  const a = Array.from(redact(row.answer)).length;
  let score = Math.min(a, 600) / 600 * 50;
  if (q >= 8 && q <= 80) score += 20;
  else if (q > 80) score += 8;
  if (row.visitor === 1) score += 15;
  if (/\n\s*(?:[-*•]|\d+[.、)])/.test(row.answer)) score += 10;
  if (row.url) score += 5;
  if (REFUSAL.test(row.answer)) score -= 40;
  return Math.max(0, Math.round(score));
}

const grams = (text: string): Set<string> => {
  const chars = Array.from(text.replace(/[\s\p{P}]/gu, ''));
  const out = new Set<string>();
  for (let i = 0; i + 1 < chars.length; i += 1) out.add(chars[i] + chars[i + 1]);
  return out;
};
function similarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const g of a) if (b.has(g)) both += 1;
  return both / (a.size + b.size - both);
}

/** A public site path only: starts with one slash, no host, no @. */
const sitePath = (url: string | null): string | null =>
  url && /^\/[^/@\s]/.test(url) && url.length <= 200 && !url.includes('//') ? url : null;

// A nickname written out that the nickname tables do not know, so the public pass could not swap it. Such a row is dropped
// here as a whole; the admin page never sees it as a candidate. Written forms recognised (made-up names):
//   群友“阿狸同学”  叫/昵称/网名 + a quoted name  “阿狸同学”说… / 「阿狸同学」：…
//   阿狸同学说… / 阿狸同学：…  和/跟/与 阿狸同学…  and the same with spaces between the characters (阿 狸 同 学说).
const OPEN = '“"「『‘';
const CLOSE = '”"」』’';
// Brackets that also wrap a name: 【阿狸同学】说, <阿狸同学>说 (#1257). 「说明」 is not a speaker, so 说 may not be followed by 明 here.
const B_OPEN = '【<《〈〔\\[';
const B_CLOSE = '】>》〉〕\\]';
const QUOTED_MEMBER = new RegExp(`群友\\s*[${OPEN}][^${CLOSE}\\n]{1,20}[${CLOSE}]`);
const NAMED_BY_QUOTE = new RegExp(`(?:叫|昵称|网名)\\s*(?:是|为|做)?\\s*[${OPEN}][^${CLOSE}\\n]{1,20}[${CLOSE}]`);
const QUOTED_SPEAKER = new RegExp(`[${OPEN}][^${CLOSE}\\n]{1,20}[${CLOSE}]\\s*(?:说|问|讲|提到|表示|回复|认为|觉得|建议|分享|[:：])`);
const BRACKET_SPEAKER = new RegExp(`[${B_OPEN}][^${B_CLOSE}\\n]{1,20}[${B_CLOSE}]\\s*(?:说(?!明)|问|讲|提到|表示|回复|认为|觉得|建议|分享|[:：])`);
// 阿狸同学说 / 阿狸同学（群友）说 / 阿狸（群友）说
const NAMED_SPEAKER = /[^\s，,。；;：:、“”"「」『』（）()]{1,12}(?:同学|学长|学姐)\s*(?:[（(][^）)\n]{1,8}[）)])?\s*(?:说|问|提到|表示|回复|讲|认为|觉得|建议|分享|[:：])/;
const ANNOTATED_SPEAKER = /[^\s，,。；;：:、“”"「」『』（）()]{1,12}[（(]\s*群友\s*[）)]\s*(?:说(?!明)|问|讲|提到|表示|回复|认为|觉得|建议|分享|[:：])/;
// 群友阿狸说. The public pseudonym 「群友 7557」 is not a name (a digit start is skipped). 群友们说 / 群友都说 / 群友经常说 are plain wording, so a name must not start with those words.
const MEMBER_SPEAKER = /群友\s*(?!\d|们|都|也|还|又|经|常|总|会|可|很|最|更|在|没|不|有|一般|通常|普遍|大多|多数|大家|基本|曾|已|先|再|就|才|有的|有些|里|中|之)[^\s，,。；;：:、“”"「」『』（）()]{2,6}\s*(?:说(?!明)|问|讲|提到|表示|回复|认为|觉得|建议|分享|[:：])/;
const WITH_NAMED = /(?:和|跟|与|同)[^\s，,。；;：:、“”"「」『』（）()]{1,8}(?:同学|学长|学姐)/;
/** Spaces and invisible characters between two Chinese characters are not a different spelling of the same name. */
const joinCjk = (text: string): string => text.replace(/(?<=[\u3400-\u9fff])[\s\u200b-\u200d\u2060\ufeff]+(?=[\u3400-\u9fff])/g, '');
export const unregisteredNick = (text: string): boolean => {
  const t = joinCjk(text.normalize('NFKC'));
  return [QUOTED_MEMBER, NAMED_BY_QUOTE, QUOTED_SPEAKER, BRACKET_SPEAKER, NAMED_SPEAKER, ANNOTATED_SPEAKER, MEMBER_SPEAKER, WITH_NAMED].some((re) => re.test(t));
};

/** Links and CQ codes are removed on purpose (they carry ids that are not text), so they are set aside before the privacy check. */
const withoutLinks = (text: string): string => text.normalize('NFKC').replace(INVISIBLE, '').replace(CQ, ' ').replace(URL_TEXT, ' ');

/**
 * True when a whole row has to go: the shared privacy rule of the knowledge-gap board (looksPrivate, #1243/#1247: any @ or
 * spelling of an address, 5+ digit runs in Arabic, Chinese or capital numerals, 微信号) hits, or an unregistered nickname shows.
 * The row is dropped as a whole, never half-cleaned.
 */
export const rowUnsafe = (text: string): boolean => {
  const plain = withoutLinks(text);
  // A kept date or year range (2020-2024) is set apart so the shared digit rule does not read it as a long number.
  const apart = plain.split(KEPT_DATE).join(' | ');
  return looksPrivate(apart) || new RegExp(CUED_NUMBER.source, 'i').test(plain) || unregisteredNick(plain);
};

/**
 * Runs the presenter with kept dates and year ranges set aside. The public presenter drops any 8-digit hyphenated run as an
 * account (「2020-2024 年」 became 「 年」), and it runs before every date check here, so the dates are swapped for
 * placeholders first and put back after. A range behind a QQ / group cue is not set aside and is dropped by the presenter.
 */
export function keepDates(present: Present): Present {
  return (text) => {
    const kept: string[] = [];
    const masked = text.normalize('NFKC').replace(KEPT_DATE, (m) => `\uE000${kept.push(m) - 1}\uE001`);
    return present(masked).replace(/\uE000(\d+)\uE001/g, (_, i: string) => kept[Number(i)] ?? '');
  };
}

/**
 * Wraps a presenter so a registered nickname that was written with spaces or invisible characters between its letters
 * (「小 周 同 学」) is first put back together, then handed to the presenter, which swaps it like any other nickname.
 */
export function spacedNicks(present: Present, nicks: readonly string[]): Present {
  const gap = '[\\s\\u00AD\\u200B-\\u200F\\u2060\\uFEFF]*';
  const patterns = nicks.filter((nick) => Array.from(nick).length >= 2)
    .map((nick) => ({ nick, re: new RegExp(Array.from(nick).map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(gap), 'gu') }));
  return (text) => present(patterns.reduce((out, { nick, re }) => out.replace(re, () => nick), text.normalize('NFKC')));
}

/** Picks 3 to 7 rows by score, skipping a row too close to one already chosen (topic variety). */
export function buildDraft(rows: PublicQaRow[], day: string, presenter: Present, intro?: string): WeeklyResult {
  const present = keepDates(presenter);
  const range = weekRange(day);
  const candidates: { pick: Pick; grams: Set<string> }[] = [];
  for (const row of rows) {
    const url = sitePath(row.url);
    const shownQuestion = present(row.question);
    const shownAnswer = present(row.answer);
    if (rowUnsafe(shownQuestion) || rowUnsafe(shownAnswer)) continue;
    const title = cut(redact(shownQuestion), TITLE_MAX);
    const summary = cut(redact(shownAnswer), SUMMARY_MAX);
    if (!url || !title || !summary || leaks(title) || leaks(summary)) continue;
    if (row.asked_on < range.from || row.asked_on > range.to) continue;
    candidates.push({ pick: { title, summary, url, askedOn: row.asked_on, score: scoreRow(row) }, grams: grams(`${title}${summary}`) });
  }
  candidates.sort((x, y) => y.pick.score - x.pick.score || (x.pick.url < y.pick.url ? -1 : 1));
  const chosen: typeof candidates = [];
  for (const c of candidates) {
    if (chosen.length >= MAX_PICKS) break;
    if (c.pick.score <= 0 || chosen.some((o) => similarity(o.grams, c.grams) > SIMILAR)) continue;
    chosen.push(c);
  }
  const items = chosen.map((c) => c.pick);
  const draft: WeeklyDraft = {
    week: range.week, from: range.from, to: range.to, label: range.label,
    title: `每周精选 · ${range.label}`,
    intro: intro ?? `${range.from} 至 ${range.to}，从站内公开问答里挑出 ${items.length} 条值得一看的问题和回答。`,
    items,
  };
  return { status: 'pending', enough: items.length >= MIN_PICKS, eligible: candidates.length, draft };
}

export const READ_QA_SQL = "SELECT id, question, answer, asked_on, url, visitor FROM public_qa WHERE asked_on >= ? AND asked_on <= ? AND url IS NOT NULL ORDER BY asked_on, id LIMIT 500";
// A published week is never rewritten by a rerun: the text readers see is the text a person approved. A withdrawn week goes back to pending.
export const UPSERT_SQL = "INSERT INTO weekly_picks (week, status, eligible, picks, draft, generated_at) VALUES (?,'pending',?,?,?,?) ON CONFLICT(week) DO UPDATE SET status='pending', eligible=excluded.eligible, picks=excluded.picks, draft=excluded.draft, generated_at=excluded.generated_at WHERE weekly_picks.status != 'published'";

/** Builds and stores the draft for the week holding `day`. Running it again for the same week replaces the row. */
export async function generateWeekly(sql: SqlDb, day: string, now: number, present: Present): Promise<StoredResult> {
  const range = weekRange(day);
  const current = await sql.prepare('SELECT status FROM weekly_picks WHERE week = ?').bind(range.week).first<{ status: string }>();
  if (current?.status === 'published') return { ...buildDraft([], day, present), kept: true };
  const rows = await sql.prepare(READ_QA_SQL).bind(range.from, range.to).all<PublicQaRow>();
  const result = buildDraft(rows, day, present);
  await sql.prepare(UPSERT_SQL).bind(range.week, result.eligible, result.draft.items.length, JSON.stringify(result.draft), new Date(now).toISOString()).run();
  return { ...result, kept: false };
}

/** The scheduled run: last week's draft, only when the week has no row yet. */
export async function generateIfMissing(sql: SqlDb, now: number, present: Present): Promise<'exists' | 'pending' | 'insufficient'> {
  const week = previousWeek(now);
  if (await sql.prepare('SELECT week FROM weekly_picks WHERE week = ?').bind(week).first()) return 'exists';
  return (await generateWeekly(sql, week, now, present)).enough ? 'pending' : 'insufficient';
}

export async function listWeekly(sql: SqlDb): Promise<{ week: string; status: string; eligible: number; picks: number; generatedAt: string }[]> {
  const rows = await sql.prepare('SELECT week, status, eligible, picks, generated_at FROM weekly_picks ORDER BY week DESC LIMIT 12').all<{ week: string; status: string; eligible: number; picks: number; generated_at: string }>();
  return rows.map((r) => ({ week: r.week, status: r.status, eligible: Number(r.eligible), picks: Number(r.picks), generatedAt: r.generated_at }));
}

export async function readWeekly(sql: SqlDb, week: string): Promise<{ status: string; eligible: number; picks: number; generatedAt: string; draft: WeeklyDraft } | null> {
  const row = await sql.prepare('SELECT status, eligible, picks, draft, generated_at FROM weekly_picks WHERE week = ?').bind(week).first<{ status: string; eligible: number; picks: number; draft: string; generated_at: string }>();
  return row ? { status: row.status, eligible: Number(row.eligible), picks: Number(row.picks), generatedAt: row.generated_at, draft: JSON.parse(row.draft) as WeeklyDraft } : null;
}
