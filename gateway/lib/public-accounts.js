// 公开正文里的账号。读取和输出时去掉，不改存储。
// 标题、描述、短名、接口和页面都用这一份，不要另写一套。

const URL = /https?:\/\/[^\s<>\]）\p{Script=Han}，。；！：、"']+/giu;
// Markdown and HTML hrefs, site paths, UUIDs, message ids and ?id= values. Digits here are
// addresses, not accounts (#1074). The label of a markdown link stays outside the match.
const MD_HREF = /\]\([^)\s]+\)/g;
const HTML_HREF = /href\s*=\s*(?:"[^"]*"|'[^']*')/gi;
const REL_URL = /(?:^|[\s（(])\/[A-Za-z][^\s<>\]）\p{Script=Han}，。；！：、"']*/gmu;
// A path written after 出处 (the model's relative path, #1307) may sit inside fullwidth parentheses;
// REL_URL needs it to follow whitespace or a parenthesis, so cover the 出处 form on its own (#1328).
// Same stop set as REL_URL (Han, fullwidth punctuation, quotes) plus the closers a cite path also ends at, so digits glued
// after the path are redacted like any other text instead of riding into the address (#1328).
const CITE_PATH = /出处[:：]\s*\/(?:qa\/[A-Za-z0-9%]|entries\?)[^\s<>\]）「」『』【】（，。；！？：、》〉“”‘’…—～·,|}!"'`*;):.?(\p{Script=Han}]*/gu;
const UUID = /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;
const HEX_ID = /\b[0-9a-fA-F]{24}\b|\b[0-9a-fA-F]{32}\b/g;
// Stops where CITE_PATH does, so `?id=<uuid>，联系<number>` leaves the number to the account rules (#1328).
const QUERY_ID = /[?&]id=[^\s&#)）'"，。；！：、,|·}!;:.?(\p{Script=Han}]+/giu;
// An arXiv id YYMM.NNNNN(vN) is kept only in arXiv context: an arxiv.org link (URL protector) or a half-width, any-case
// `arXiv` / `arXiv:` prefix. Fullwidth ａｒＸｉｖ is not a label. A bare one is an account shape and is redacted (#1604).
// Old-style ids (hep-th/9901001) keep their 7 digits, only for the known archive names.
const ARXIV_NUM = "[0-9]{2}(?:0[1-9]|1[0-2])\\.[0-9]{4,5}(?:v[0-9]{1,3})?(?![0-9０-９A-Za-z_]|[.．][0-9０-９])";
const ARXIV_LABELED = new RegExp(`(?<![A-Za-z0-9_])arxiv(?:\\.org)?(?:[\\s:：]|/(?:abs|pdf|html)/)*${ARXIV_NUM}`, "gi");
const ARXIV_OLD = /(?<![A-Za-z0-9_\-])(?:hep-(?:th|ph|lat|ex)|astro-ph|cond-mat|math-ph|nucl-(?:th|ex)|gr-qc|quant-ph|q-bio|q-fin|nlin|physics|math|cs|stat)(?:\.[A-Z]{2})?\/[0-9]{2}(?:0[1-9]|1[0-2])[0-9]{3}(?![0-9A-Za-z_])/g;
const PROTECTORS = [ARXIV_LABELED, ARXIV_OLD, URL, MD_HREF, HTML_HREF, REL_URL, CITE_PATH, UUID, HEX_ID, QUERY_ID];
// Digits joined by dots (also fullwidth) or glued to a "[REDACTED]" placeholder, which stands for a hidden 5+ digit run;
// an optional vN tail rides along. Redacted when 5+ digits and the first group has 4+ digits or a placeholder is present,
// (or any group has 6+ digits), so "2301.12345v2" goes while "1.2.34567" and "3.14159" stay.
const DOT_CHAIN = /(?<![0-9０-９A-Za-z_])(?:[0-9０-９]|\[REDACTED\])+(?:[.．](?:[0-9０-９]|\[REDACTED\])+)*(?:v[0-9]{1,3})?(?![0-9０-９A-Za-z_])/g;
// 5–11 digits, spaces or hyphens allowed between them. A letter on either side means an
// identifier fragment (the UUID case), not an account. ISO dates are not accounts.
const ACCOUNT_RUN = /(?<![0-9０-９A-Za-z_])(?<![0-9０-９][.．])[0-9０-９](?:[\s\u3000\-－]?[0-9０-９]){4,10}(?![0-9０-９A-Za-z_])/gu;
const ISO_DATE = /^\d{4}-\d{1,2}-\d{1,2}$/;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const MOBILE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const QQ_KEYWORD = /(?:qq|扣扣|q\s*q)[号号码:：\s]{0,4}\d{5,11}/gi;
// With a QQ / 群 / 加我 keyword a dot (also fullwidth) between the digits does not hide the account.
const DOTTED_KEYWORD = /(?:qq|扣扣|q\s*q|(?<![\p{L}\p{N}_])群(?!友)|加我|加好友|微信|vx|wx|手机|联系我?|uin|uid|账号|帐号)[号码是为:：=＝\s\u3000]{0,12}[0-9０-９](?:[.．\s\u3000\-－]?[0-9０-９]){4,13}(?:v[0-9]{1,3})?(?![0-9０-９A-Za-z_])/giu;
const AT_QQ = /(?:@|cq:at,qq=)\d{5,11}\b/gi;
// 标记后面的 5–12 位。数字之间可以有空格或连字符。
const LABELED = /(?:qq群|q群|群号码|群号|账号|帐号|(?<![a-z0-9_])(?:uin|uid))[:：\s]{0,4}[0-9０-９](?:[\s\u3000\-－]?[0-9０-９]){4,11}/giu;
// 「群友」是化名，不是群号。前面已是字的「一群」也不算。
const GROUP_WORD = /(?<![\p{L}\p{N}_])群(?!友)[:：\s]{0,4}[0-9０-９](?:[\s\u3000\-－]?[0-9０-９]){5,11}/gu;
const PAREN = /[（(]([^（）()]{0,80})[）)]/g;
const FULLWIDTH_RUN = /(?<![０-９])[０-９]{6,12}(?![０-９])/g;
const EMPTY_PAREN = /[（(][\s\u3000]*[）)]/g;

function toAsciiDigits(s) {
  return s.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

function redactParens(text) {
  return text.replace(PAREN, (whole, inner) => {
    const compact = toAsciiDigits(inner).replace(/[\s\u3000\-－]/g, "");
    if (/^\d{6,12}$/.test(compact)) return "";
    const stripped = inner.replace(/(?<![0-9０-９])[0-9０-９]{6,12}(?![0-9０-９])/g, "");
    if (!stripped.replace(/[\s\u3000\-－，。、：:；;！!？?·.]/g, "")) return "";
    return whole[0] + stripped + whole[whole.length - 1];
  });
}

/**
 * 「群友 1234 0」and「群友 7 7409」are a short alias number beside an ordinary number, not one account.
 * A contiguous 5–11 digit run, a 9-digit grouping, and 4+4 like「8086 1001」still match.
 */
function keepGluedShortNumber(ascii) {
  if (!/[\s\u3000]/.test(ascii)) return false;
  const compact = ascii.replace(/[\s\u3000\-]/g, "");
  if (compact.length >= 9) return false;
  const parts = ascii.split(/[\s\u3000]+/).map((part) => part.replace(/-/g, ""));
  if (parts.some((part) => !/^\d+$/.test(part))) return false;
  const longest = Math.max(...parts.map((part) => part.length));
  const shortest = Math.min(...parts.map((part) => part.length));
  return shortest <= 2 && longest <= 4;
}

function dropDottedAccounts(part) {
  return part.replace(DOT_CHAIN, (m) => {
    const hasPlaceholder = m.includes("[REDACTED]");
    if (!hasPlaceholder && !/[.．]/.test(m)) return m;
    const groups = toAsciiDigits(m).replace(/v[0-9]{1,3}$/, "").split(/[.．]/).map((g) => (g.match(/\[REDACTED\]|\d/g) ?? []).reduce((n, t) => n + (t.length > 1 ? 5 : 1), 0));
    const total = groups.reduce((a, b) => a + b, 0);
    return total >= 5 && (hasPlaceholder || groups[0] >= 4 || Math.max(...groups) >= 6) ? "" : m;
  });
}

function dropAccountRuns(part) {
  return part.replace(ACCOUNT_RUN, (m) => {
    const ascii = toAsciiDigits(m).replace(/－/g, "-");
    if (ISO_DATE.test(ascii) || keepGluedShortNumber(ascii)) return m;
    if (!/[\s\u3000]/.test(ascii)) return "";
    // A finished account may sit beside a score: "999999999 3∶0" must keep the 3.
    const asciiPieces = ascii.split(/[\s\u3000]+/).map((piece) => piece.replace(/-/g, ""));
    if (!asciiPieces.some((piece) => piece.length >= 5)) return "";
    return m.replace(/[0-9０-９](?:[\-－]?[0-9０-９])*/g, (chunk) => {
      const n = toAsciiDigits(chunk).replace(/[－\-]/g, "");
      return n.length >= 5 ? "" : chunk;
    });
  });
}

function redactSegment(part) {
  // 先按数字块脱敏一遍，再去括号：「12345()123456789」去掉空括号会连成 14 位，超过 11 位不算账号（#1291）。
  // 后面照旧再扫一遍，括号两边拼出来的账号（「123()4567」）仍然去掉。
  const labeled = redactParens(dropAccountRuns(dropDottedAccounts(part
    .replace(EMAIL, "")
    .replace(MOBILE, "")
    .replace(QQ_KEYWORD, "")
    .replace(AT_QQ, "")
    .replace(DOTTED_KEYWORD, "")
    .replace(LABELED, "")
    .replace(GROUP_WORD, ""))))
    .replace(FULLWIDTH_RUN, "")
    .replace(EMPTY_PAREN, "");
  return dropAccountRuns(labeled).replace(EMPTY_PAREN, "");
}

// Fenced blocks (an unclosed fence runs to the end) and single-line inline code.
const CODE_SPAN = /^[ \t]*(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:\n[ \t]*\1[`~]*[ \t]*(?=\n|(?![\s\S]))|(?![\s\S]))|(?![\s\S]))|`[^`\n]+`/gm;

/**
 * 代码里的空括号（`foo()`、`（）`）是语法，不是被脱敏后留下的空壳（#1287）。
 * 按区间保留：只在原文上标出这些位置，不改文本，所以其他保护区间（链接、?id=）的边界和 main 一致。
 */
function codeEmptyParenRanges(text) {
  const ranges = [];
  for (const span of text.matchAll(CODE_SPAN)) {
    for (const p of span[0].matchAll(EMPTY_PAREN)) {
      ranges.push([span.index + p.index, span.index + p.index + p[0].length]);
    }
  }
  return ranges;
}

function protectedRanges(text, extra = []) {
  const ranges = [...extra];
  for (const re of PROTECTORS) {
    const copy = new RegExp(re.source, re.flags);
    for (const m of text.matchAll(copy)) ranges.push([m.index, m.index + m[0].length]);
  }
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (!last || range[0] > last[1]) merged.push(range);
    else last[1] = Math.max(last[1], range[1]);
  }
  return merged;
}

/** Apply `f` only outside URLs, link hrefs, UUIDs and ids. Those spans are copied through. */
export function outsideProtected(text, f, extra = []) {
  const ranges = protectedRanges(text, extra);
  if (!ranges.length) return f(text);
  let out = "";
  let last = 0;
  for (const [start, end] of ranges) {
    out += f(text.slice(last, start)) + text.slice(start, end);
    last = end;
  }
  return out + f(text.slice(last));
}

/** 去掉公开正文里的邮箱、手机号、QQ 号、群号和其他 5–11 位账号形状。URL、href、UUID 和 id 里的数字保留。 */
export function redactPublicAccounts(text) {
  if (typeof text !== "string" || !text) return text ?? "";
  const out = outsideProtected(text, redactSegment, codeEmptyParenRanges(text));
  // A sentence that was only a keyword plus a dotted number must not become an empty string (#1604).
  return out.trim() === "" && text.trim() !== "" && /[0-9０-９\]][.．][0-9０-９\[]/.test(text) ? "[已隐藏]" : out;
}

/** 周报摘要的对外字段。不改传入的对象。 */
export function redactDigest(digest) {
  if (typeof digest === "string") return redactPublicAccounts(digest);
  if (!digest || typeof digest !== "object") return digest;
  const next = { ...digest };
  if (typeof next.overview === "string") next.overview = redactPublicAccounts(next.overview);
  if (Array.isArray(next.items)) {
    next.items = next.items.map((item) => {
      if (!item || typeof item !== "object") return item;
      const copy = { ...item };
      if (typeof copy.title === "string") copy.title = redactPublicAccounts(copy.title);
      if (typeof copy.reason === "string") copy.reason = redactPublicAccounts(copy.reason);
      return copy;
    });
  }
  return next;
}
