// No imports: the site Worker, the group Worker and the dashboard UI (#1258) all load this one file.
/**
 * The single redaction rule (#1214, #1241, #1246, #1255, #1258). board.ts (redactPhrase), dashboard/desensitize.ts and
 * dashboard-ui's gap-metrics.ts only add their own output format on top: what the hidden part is replaced with.
 */

export const HIDDEN_TOPIC = '[已隐藏]';
const SEPARATORS = /[\s\-.。·・_‐-―−]/g;
// 微信号 written out: a 6+ character handle after a 微信 keyword (an English keyword needs a separator, so wxpython is fine).
const WECHAT = /(?<![a-z])(?:(?:微信号?|威信)[\s:：=是为]*|(?:vx|v信|wx|wechat|weixin)[\s:：=是为]+)[a-z][a-z0-9_-]{5,19}/i;
const WXID = /(?<![a-z0-9])wxid_[a-z0-9_-]{4,}/i;
// "name at host dot com" (点 / 。 / . for dot too), with or without brackets around the words. The last label must be a
// common top-level domain, so "look at the dot product" is not an address (#1244). Hyphens count as spaces: name-at-host-dot-com (#1263).
const TLD = '(?:com|net|org|cn|edu|gov|io|co|me|info|cc|top|xyz|app|dev|ai|uk|jp|hk|tw|us)(?![a-z0-9])';
const DOT = '[([{<]?[\\s-]*(?:dot|点|。|\\.)[\\s-]*[)\\]}>]?';
const AT_DOT = new RegExp(`[a-z0-9_%+-]+[\\s-]*[([{<]?[\\s-]*at[\\s-]*[)\\]}>]?[\\s-]*[a-z0-9-]+(?:[\\s-]*${DOT}[\\s-]*[a-z0-9-]+)*?[\\s-]*${DOT}[\\s-]*${TLD}`, 'i');
// 艾特 / 爱特 / 阿特 is "@" only inside an address: name艾特host点com, with or without a Latin name (小明艾特example点com), or
// name艾特163 with the ".com" left out after a well-known mail provider. A topic that merely says 艾特 stays visible (#1246).
const ZH_EMAIL = /[a-z0-9_%+-]*\s*[艾爱阿]特\s*[a-z0-9-]+(?:\s*[([{<]?\s*(?:dot|点|。|\.)\s*[)\]}>]?\s*[a-z0-9-]+)+|[a-z0-9_%+-]+\s*[艾爱阿]特\s*(?:163|126|139|188|yeah|qq|gmail|outlook|hotmail|foxmail|yahoo|icloud|sina|sohu|proton|protonmail)(?![a-z0-9])/i;

// A date is kept as written (#1241): 2026-10-27, 2026年10月27日, 10月27日, 20261027, 2026-2027, 2026-27 (a school year), and a
// range of those (2026-10-19-2026-10-25). Only a real calendar shape counts (year 19xx/20xx, month 1-12, day 1-31), and a digit
// run joined to it by a separator is not a date: "1234-5678-90" and "5678-90" stay private (#1255).
const MONTH = '(?:0?[1-9]|1[0-2])';
const DAY_OF_MONTH = '(?:0?[1-9]|[12]\\d|3[01])';
const ONE_DATE = `(?:(?:19|20)\\d{2}[-/.年]${MONTH}(?:[-/.月]${DAY_OF_MONTH}[日号]?)?|${MONTH}月${DAY_OF_MONTH}[日号]|20\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01]))`;
const DATE_SOURCE = `(?<![\\d\\-/.·_])(?:${ONE_DATE}[-~至到—–]${ONE_DATE}|${ONE_DATE}|(?:19|20)\\d{2}[-~至到](?:(?:19|20)\\d{2}|1[3-9]|[2-9]\\d))(?![\\d]|[-/.·_]\\d)`;
const DATE = new RegExp(DATE_SOURCE, 'g');

// A number after a QQ keyword is an account number however it is cut up or written: QQ：123…, QQ(2026-10-19), qq#20261019,
// QQ账号, QQ群, 加Q, Q号. The date exemption never applies to it. A version (QQ 9.0.8) is not a number.
// The cue may be spaced (QQ 号, Q Q) and the number may follow a dash or tilde (QQ—, QQ–, QQ~).
const QQ_WORD = '(?<![a-z])(?:q\\s?q|扣扣|企鹅|加q|q号|q群)(?:\\s*(?:群号?|账号|帐号|号+码?))*';
// Between a cue and its digits: spaces, colons, = (full-width too), brackets, dashes, and also . and / (QQ.2026-10-19, QQ/2020-2024).
const CUE_SEP = '[\\s:：=＝是为(（#＃\\[【「—–~_./-]*';
const QQ_ID_SOURCE = `${QQ_WORD}${CUE_SEP}(?!\\d{1,2}(?:\\.\\d{1,3}){1,3}(?!\\d)(?![\\d\\-.·_/]\\d|\\s+\\d))\\d[\\d\\s\\-.·_/~]{3,}\\d[)）\\]】」]?`;
const QQ_ID = new RegExp(QQ_ID_SOURCE, 'gi');
// 手机号 / 电话 / 微信 / vx … followed by digits is an identifier too, and a year range (微信 2020-2024) is no exemption there
// (#1267). A bare year after such a label ("微信 2020 年") stays: the digits must run on past 4 characters.
// A bare 手机 / 电话 followed by a year range and 年 is a sentence about years, not a number (#1271: 手机 2020-2024 年销量).
const LABEL_SEP = CUE_SEP;
const YEAR_RANGE_NIAN = '(?:19|20)\\d{2}\\s*[-~至到–—]\\s*(?:(?:19|20)\\d{2}|\\d{2})\\s*年';
const LABEL_WORD = `(?<![a-z])(?:手机号+码?|(?:手机|电话)(?!${LABEL_SEP}${YEAR_RANGE_NIAN})|微信号*|薇信|威信|群号|账号|帐号|uin|q[\\u200b-\\u200d\\u2060\\ufeff]+q|vx|v信|wx|wechat|weixin)`;
const LABEL_ID = new RegExp(`${LABEL_WORD}${CUE_SEP}(?!\\d{1,2}(?:\\.\\d{1,3}){1,3}(?!\\d)(?![\\d\\-.·_/]\\d|\\s+\\d))\\d[\\d\\s\\-.·_/~至到—–]{3,}\\d[)）\\]】」]?`, 'gi');

/** An account cue (QQ, 微信, 手机号, 群号, uin …): a version, port or date written right after one is a number, not a version. */
export const ACCOUNT_HINT = new RegExp(`(?:${QQ_WORD}|${LABEL_WORD})`, 'i');

const CUE_THEN_SEP = new RegExp(`(?:${ACCOUNT_HINT.source})${LABEL_SEP}`, 'gi');
/** True when an account cue ends right at `index` of `text`, only separators (QQ：, 微信 , 手机号=) between it and the digits there. */
export function cueAttachedAt(text: string, index: number): boolean {
  const from = Math.max(0, index - 24);
  for (const m of text.slice(from).matchAll(CUE_THEN_SEP)) if (from + m.index + m[0].length === index) return true;
  return false;
}

const ZH_DIGITS: Record<string, string> = { 零: '0', 〇: '0', 壹: '1', 贰: '2', 叁: '3', 肆: '4', 伍: '5', 陆: '6', 柒: '7', 捌: '8', 玖: '9', 一: '1', 幺: '1', 二: '2', 两: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9' };
const ZH_DIGIT = /[零〇壹贰叁肆伍陆柒捌玖一幺二两三四五六七八九]/g;
const EMAIL_PIECE = /[^\s@]*@[^\s@]*/g;
const DIGIT_RUN = /[0-9零〇壹贰叁肆伍陆柒捌玖一幺二两三四五六七八九](?:[\s\-.。·・_‐-―−]*[0-9零〇壹贰叁肆伍陆柒捌玖一幺二两三四五六七八九])+/g;

/** The text as the checks read it: NFKC and lower case, Chinese digits (capitals included) as digits, each date set apart. */
function readable(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(ZH_DIGIT, (c) => ZH_DIGITS[c]).replace(QQ_ID, 'qq 00000').replace(LABEL_ID, 'qq 00000').replace(DATE, '|');
}

/**
 * True when the text may carry an identifier. Same rule as redactTerm (#1214), plus the spellings it has to survive:
 * NFKC first (full-width digits and ＠), Chinese digits (一三八…, 壹贰叁…) read as digits, then an @, a 5+ digit
 * run once spaces, hyphens, dots and dashes are removed (dotted phone numbers), an "at … dot" or 艾特 address, or a 微信号.
 * A date is not an identifier: it is set apart before the digit check.
 */
export function looksPrivate(value: string): boolean {
  const text = readable(value);
  return text.includes('@') || /\d{5,}/.test(text.replace(SEPARATORS, '')) || AT_DOT.test(text) || ZH_EMAIL.test(text) || WECHAT.test(text) || WXID.test(text);
}

/** True when the text holds a date (or date range) the rule keeps. */
export function hasDate(value: string): boolean {
  return new RegExp(DATE_SOURCE).test(value);
}

/** Replaces each number written after a QQ keyword (the keyword goes too) with `replacement(match)`. */
export function replaceQqIds(value: string, replacement: string | ((match: string) => string)): string {
  return value.replace(QQ_ID, replacement as string);
}

/** Replaces each number written after a 手机号 / 微信 / vx … label (the label goes too) with `replacement(match)`. */
export function replaceLabeledIds(value: string, replacement: string | ((match: string) => string)): string {
  return value.replace(LABEL_ID, replacement as string);
}

// A run of digits (Chinese digits included) with only separators between them: 5 or more is hidden.
function hideDigitRuns(piece: string, hidden: string): string {
  return piece.replace(DIGIT_RUN, (run) => run.replace(/[^0-9零〇壹贰叁肆伍陆柒捌玖一幺二两三四五六七八九]/g, '').length >= 5 ? hidden : run);
}

function maskPiece(piece: string, hidden: string): string {
  return hideDigitRuns(piece.replace(ZH_EMAIL, hidden).replace(EMAIL_PIECE, hidden).replace(AT_DOT, hidden).replace(WECHAT, hidden).replace(WXID, hidden), hidden);
}

function eachOutsideDates(value: string, mask: (piece: string) => string): string {
  let out = '';
  let last = 0;
  for (const m of value.matchAll(DATE)) {
    out += mask(value.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + mask(value.slice(last));
}

/** Only the digit runs of maskPrivate (dates kept), for a caller that hides e-mails and handles in its own format. */
export function maskDigitRuns(value: string, hidden: string): string {
  return eachOutsideDates(value, (piece) => hideDigitRuns(piece, hidden));
}

/**
 * The text with every private part replaced by `hidden` and each date kept as written. Expects NFKC text (callers
 * normalize first). The callers differ only in `hidden`: '[已隐藏]' on the gap page, ' ' in the weekly board.
 */
export function maskPrivate(value: string, hidden: string): string {
  return eachOutsideDates(value.replace(QQ_ID, hidden).replace(LABEL_ID, hidden), (piece) => maskPiece(piece, hidden));
}
