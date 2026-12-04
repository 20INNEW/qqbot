// 每周精选的公开页（#1208）：把 D1 `weekly_picks`（#1210 写入）的一行变成访客能看的一周，再变成给爬虫的正文和 JSON-LD。
// 可见正文和 JSON-LD 都从同一个 view 生成，字段不会不一致。
import { qaPublicText, stripContacts } from "./qa-document.js";
import { QA_CANONICAL_PATH } from "./qa-permalink.js";
import { ENTRY_CANONICAL_PATH } from "./entry-permalink.js";

export const WEEK_DAY = /^\d{4}-\d{2}-\d{2}$/;
export const WEEKLY_LIST_PATH = "/weekly";
const WEEK_PATH = /^\/weekly\/(\d{4}-\d{2}-\d{2})$/;
const ITEMS_MAX = 20;
const TITLE_MAX = 80;
const INTRO_MAX = 500;
const SUMMARY_MAX = 300;

/** 一周用周一的日期做编号，和周报的 `weekly-FROM-TO` 窗口同一个历法。 */
export function isWeekDay(value) {
  if (typeof value !== "string" || !WEEK_DAY.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  // 13 月、00 月这类日期让 Date 变成 Invalid Date，toISOString 会抛 RangeError；这里只比数字，不抛。
  if (m < 1 || m > 12 || d < 1) return false;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** #1210 的 weekly_picks.status：`pending` 待审、`published` 已发布、`withdrawn` 撤回。公开页只展示 `published`。 */
export const PUBLIC_STATUS = "published";
export const PICKS_MIN = 3;

export const weeklyPath = (week) => `${WEEKLY_LIST_PATH}/${week}`;

/** `/weekly` → list；`/weekly/<日期>` → week（日期不合法也算 week，由调用方回 404）；其他 undefined。 */
export function parseWeeklyPath(pathname) {
  if (pathname === WEEKLY_LIST_PATH) return { kind: "list" };
  const match = WEEK_PATH.exec(pathname);
  return match ? { kind: "week", week: match[1] } : undefined;
}

export function weekEnd(week) {
  const d = new Date(`${week}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 6);
  return d.toISOString().slice(0, 10);
}

// 渲染前的最后一道。redactPublicAccounts 已经去掉了账号形状，这里再按“不该出现什么”扫一遍。
// 规则和 #1214 的 redactTerm 对齐：先 NFKC 归一化（全角数字、全角＠变半角），再去掉数字之间的空格、横线、点等分隔符后判断数字串，
// 连续 5 位以上不论怎么拆开都算（QQ 号、群号、手机号）；邮箱含 at/dot 写法；微信号看“微信/vx/wx”这类标签。
// 命中的文字整段不渲染，不尝试再改写。只扫文字；链接地址由 isPublicSourcePath 单独校验，里面的 id 不是身份。
const EMAIL = /[\p{L}\p{N}._%+-]+\s*@\s*[\p{L}\p{N}.-]+\.[\p{L}]{2,}/u;
// “name at example dot com”“name[at]example[dot]com”“name 艾特 example 点 com”
const TLD = "(?:com|cn|net|org|edu|gov|io|co|me|info|top|xyz|qq)";
const OPEN = "[\\[({<【（]?";
const CLOSE = "[\\])}>】）]?";
const EMAIL_WORDS = new RegExp(`[\\p{L}\\p{N}._%+-]+\\s*${OPEN}\\s*(?:at|艾特)\\s*${CLOSE}\\s*[\\p{L}\\p{N}-]+(?:\\s*${OPEN}\\s*(?:dot|点|\\.|。)\\s*${CLOSE}\\s*[\\p{L}\\p{N}-]+)*\\s*${OPEN}\\s*(?:dot|点|\\.|。)\\s*${CLOSE}\\s*${TLD}(?![\\p{L}\\p{N}])`, "iu");
const LABELLED = /(?:群号|群\s*id|QQ|扣扣|uin|qq号)\s*[:：=]?\s*\d/i;
// 微信号：标签后是 号/id 或冒号再接 6～20 位账号，或者直接接带数字的 6～20 位账号。
const WECHAT_LABEL = "(?:微信|薇信|威信|v信|vx|wx|wechat|weixin)";
const WECHAT = new RegExp(`${WECHAT_LABEL}\\s*(?:(?:号|id)\\s*[:：=是为]?\\s*|[:：=是为]\\s*)[a-z][a-z0-9_-]{5,19}|${WECHAT_LABEL}\\s*[:：=]?\\s*(?=[a-z_-]*\\d)[a-z][a-z0-9_-]{5,19}`, "i");
const LONG_DIGITS = /\d{5,}/;
// 零宽字符、软连字符、BOM：夹在邮箱或数字里躲过扫描，扫描和清洗前先拿掉。
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u00ad\ufeff\u180e]/g;
// 邮箱里用「。」「｡」当点：user@example。com
const EMAIL_IDEOGRAPHIC_DOT = /([\p{L}\p{N}._%+-]+\s*@\s*[\p{L}\p{N}-]+(?:\s*[.。｡．]\s*[\p{L}\p{N}-]+)+)/gu;
// 中文数字写的号码：一二三四五六七八、幺（读作一）、大写壹贰叁…；转成阿拉伯数字后按数字串判断。
const CN_DIGITS = { 零: "0", 〇: "0", 一: "1", 幺: "1", 二: "2", 两: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9", 壹: "1", 贰: "2", 叁: "3", 肆: "4", 伍: "5", 陆: "6", 柒: "7", 捌: "8", 玖: "9" };
const CN_DIGIT_CHARS = /[零〇一幺二两三四五六七八九壹贰叁肆伍陆柒捌玖]/g;
const stripInvisible = (text) => String(text ?? "").replace(INVISIBLE, "");
const dotEmails = (text) => text.replace(EMAIL_IDEOGRAPHIC_DOT, (m) => m.replace(/[。｡．]/g, "."));
// 日期（2026-10-19）和年份区间（2020-2024）里数字之间有连字符，但不是账号；合并数字前先拿掉。
const DATE_OR_YEARS = /\d{4}-\d{1,2}-\d{1,2}|\d{4}\s*[-–]\s*\d{4}/g;
const DIGIT_SEPARATORS = /(?<=\d)[\s\-–—.·•_,，]+(?=\d)/g;

// src/redaction.ts 的 looksPrivate（#1258 统一后的唯一规则）逐字对应的一份：这个文件要在 plain node 的 gateway 测试里加载，读不了 TypeScript。
// 微信号一项不抄：#1214 的写法会把 “WeChat official account” 这类英文句子也当微信号，公开页沿用上面更严的 WECHAT（要带 号/冒号或数字）。
// test/redaction.ts 里有一例拿同一批写法对照两边，改规则时两处一起改。
const GAP_SEPARATORS = /[\s\-.。·・_‐-―−]/g;
const GAP_WXID = /(?<![a-z0-9])wxid_[a-z0-9_-]{4,}/i;
const GAP_TLD = "(?:com|net|org|cn|edu|gov|io|co|me|info|cc|top|xyz|app|dev|ai|uk|jp|hk|tw|us)(?![a-z0-9])";
const GAP_DOT = "[([{<]?[\\s-]*(?:dot|点|。|\\.)[\\s-]*[)\\]}>]?";
const GAP_AT_DOT = new RegExp(`[a-z0-9_%+-]+[\\s-]*[([{<]?[\\s-]*at[\\s-]*[)\\]}>]?[\\s-]*[a-z0-9-]+(?:[\\s-]*${GAP_DOT}[\\s-]*[a-z0-9-]+)*?[\\s-]*${GAP_DOT}[\\s-]*${GAP_TLD}`, "i");
const GAP_ZH_EMAIL = /[a-z0-9_%+-]*\s*[艾爱阿]特\s*[a-z0-9-]+(?:\s*[([{<]?\s*(?:dot|点|。|\.)\s*[)\]}>]?\s*[a-z0-9-]+)+|[a-z0-9_%+-]+\s*[艾爱阿]特\s*(?:163|126|139|188|yeah|qq|gmail|outlook|hotmail|foxmail|yahoo|icloud|sina|sohu|proton|protonmail)(?![a-z0-9])/i;
const GAP_MONTH = "(?:0?[1-9]|1[0-2])";
const GAP_DAY = "(?:0?[1-9]|[12]\\d|3[01])";
const GAP_ONE_DATE = `(?:(?:19|20)\\d{2}[-/.年]${GAP_MONTH}(?:[-/.月]${GAP_DAY}[日号]?)?|${GAP_MONTH}月${GAP_DAY}[日号]|20\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01]))`;
const GAP_DATE = new RegExp(
  `(?<![\\d\\-/.·_])(?:${GAP_ONE_DATE}[-~至到—–]${GAP_ONE_DATE}|${GAP_ONE_DATE}|(?:19|20)\\d{2}[-~至到](?:(?:19|20)\\d{2}|1[3-9]|[2-9]\\d))(?![\\d]|[-/.·_]\\d)`,
  "g",
);
const GAP_QQ_WORD = "(?<![a-z])(?:q\\s?q|扣扣|企鹅|加q|q号|q群)(?:\\s*(?:群号?|账号|帐号|号+码?))*";
const GAP_CUE_SEP = "[\\s:：=＝是为(（#＃\\[【「—–~_./-]*";
const GAP_QQ_ID = new RegExp(`${GAP_QQ_WORD}${GAP_CUE_SEP}(?!\\d{1,2}(?:\\.\\d{1,3}){1,3}(?!\\d)(?![\\d\\-.·_/]\\d|\\s+\\d))\\d[\\d\\s\\-.·_/~]{3,}\\d[)）\\]】」]?`, "gi");
// 裸「手机 / 电话」后面跟年份区间加「年」是在说年份（#1271：手机 2020-2024 年销量），不是号码。
const GAP_YEAR_RANGE_NIAN = "(?:19|20)\\d{2}\\s*[-~至到–—]\\s*(?:(?:19|20)\\d{2}|\\d{2})\\s*年";
const GAP_LABEL_WORD = `(?<![a-z])(?:手机号+码?|(?:手机|电话)(?!${GAP_CUE_SEP}${GAP_YEAR_RANGE_NIAN})|微信号*|薇信|威信|群号|账号|帐号|uin|q[\\u200b-\\u200d\\u2060\\ufeff]+q|vx|v信|wx|wechat|weixin)`;
const GAP_LABEL_ID = new RegExp(`${GAP_LABEL_WORD}${GAP_CUE_SEP}(?!\\d{1,2}(?:\\.\\d{1,3}){1,3}(?!\\d)(?![\\d\\-.·_/]\\d|\\s+\\d))\\d[\\d\\s\\-.·_/~至到—–]{3,}\\d[)）\\]】」]?`, "gi");
const GAP_ZH_DIGITS = { 零: "0", 〇: "0", 壹: "1", 贰: "2", 叁: "3", 肆: "4", 伍: "5", 陆: "6", 柒: "7", 捌: "8", 玖: "9", 一: "1", 幺: "1", 二: "2", 两: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9" };
export function looksPrivate(value) {
  const text = String(value).normalize("NFKC").toLowerCase().replace(/[零〇壹贰叁肆伍陆柒捌玖一幺二两三四五六七八九]/g, (c) => GAP_ZH_DIGITS[c]).replace(GAP_QQ_ID, "qq 00000").replace(GAP_LABEL_ID, "qq 00000").replace(GAP_DATE, "|");
  return text.includes("@") || /\d{5,}/.test(text.replace(GAP_SEPARATORS, "")) || GAP_AT_DOT.test(text) || GAP_ZH_EMAIL.test(text) || GAP_WXID.test(text);
}

// 邮箱的各种拆写：fake.user (@) example.com、fake.user＠example点com、fake.user @ example . com。
// NFKC 后把 艾特 当 @、点/。当 ".", 再看 “@ 后（可隔空格或括号）跟 域名.后缀”。
const AT_HOST = /@\s*[)\]}>】）]?\s*[\p{L}\p{N}-]+(?:\s*\.\s*[\p{L}\p{N}-]+)+/u;
const emailish = (text) => AT_HOST.test(text.normalize("NFKC").replace(/艾特/g, "@").replace(/[点。｡]/g, "."));

/** 文字里还有禁止的身份形状就返回 true。数字之间只有空格、连字符或点时按连续算。和 #1214 的 redactTerm 共用 looksPrivate。 */
export function hasForbiddenIdentity(text) {
  const t = dotEmails(stripInvisible(text).normalize("NFKC"));
  if (looksPrivate(t) || emailish(t)) return true;
  if (EMAIL.test(t) || EMAIL_WORDS.test(t) || LABELLED.test(t) || WECHAT.test(t) || LONG_DIGITS.test(t)) return true;
  const arabic = t.replace(CN_DIGIT_CHARS, (c) => CN_DIGITS[c]);
  return LONG_DIGITS.test(arabic.replace(DATE_OR_YEARS, " ").replace(DIGIT_SEPARATORS, ""));
}

// 不在昵称表里的昵称也要兜住：看起来像人名或昵称的引用一律换成「群友N」（同一段文字里同一个名字同一个 N）。
// 群友“…”、「某某同学」、叫/昵称/网名“…”、@某人。邮箱形状先由 hasForbiddenIdentity 整段拦掉，所以这里的 @ 只会是提及。
const OPEN_Q = "[“\"「『‘']";
const CLOSE_Q = "[”\"」』’']";
const NAME_REFS = [
  new RegExp(`群友\\s*${OPEN_Q}([^”\"」』’'\\n]{1,20})${CLOSE_Q}`, "gu"),
  new RegExp(`${OPEN_Q}([^”\"」』’'\\s]{1,12}同学)${CLOSE_Q}`, "gu"),
  new RegExp(`(?:名叫|叫做?|昵称[是为叫]?|网名[是为叫]?|id[是为叫]?)\\s*${OPEN_Q}([^”\"」』’'\\n]{1,20})${CLOSE_Q}`, "giu"),
  /(?<![\p{L}\p{N}._%+-])[@＠]([\p{L}\p{N}_-]{1,12})/gu,
];
/** 已经是「群友 3」「群友3」这种化名的不再改。 */
const ALREADY = /^群友\s?\d+$/;

export function maskNameReferences(text) {
  const seen = new Map();
  const label = (name) => {
    if (ALREADY.test(name)) return name;
    if (!seen.has(name)) seen.set(name, `群友${seen.size + 1}`);
    return seen.get(name);
  };
  let out = String(text);
  for (const re of NAME_REFS) {
    out = out.replace(re, (whole, name) => {
      const id = label(name);
      // 保留前缀词（群友 / 叫），只换名字：群友“阿狸”说 → 群友1说；叫“阿狸” → 叫群友1。
      return whole.startsWith("群友") ? id : whole.replace(/[“"「『‘'].*$|[@＠].*$/su, "") + id;
    });
  }
  return out;
}

/** 昵称表里的名字被空格拆开（小 周 同 学）时先合回去，让精确匹配认得出。只处理文字里去掉空白后确实含这个昵称的。 */
export function collapseSpacedNicknames(text, nicks) {
  if (!/\s/.test(text)) return text;
  const compact = text.replace(/\s+/gu, "");
  let out = text;
  for (const nick of nicks) {
    const chars = [...nick.normalize("NFKC").replace(/\s+/gu, "")];
    if (chars.length < 2 || chars.length > 20 || !compact.includes(chars.join(""))) continue;
    const re = new RegExp(chars.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\u3000]*"), "gu");
    out = out.replace(re, () => chars.join(""));
  }
  return out;
}

const YEAR_RANGE = /(?<![\d\-/.·_])(?:19|20)\d{2}[-~至到](?:19|20)\d{2}(?![\d]|[-/.·_]\d)/g;

/** 清洗后的文字；清洗后仍有禁止形状时返回 undefined。 */
function safeText(value, max, present) {
  if (typeof value !== "string") return undefined;
  const raw = stripInvisible(value);
  // 邮箱的拆写先整段拦掉，免得被当成 @ 提及改写后留下半截。
  if (emailish(raw) || EMAIL_WORDS.test(raw.normalize("NFKC"))) return undefined;
  // 年份区间（2020-2024）会被昵称假名化和 stripContacts 当成 8 位账号删掉，留下「 年」；先换成占位符，清洗后再换回，真账号形状仍由 hasForbiddenIdentity 扫。
  const years = [];
  const held = raw.replace(YEAR_RANGE, (m) => `\ue000${years.push(m) - 1}\ue001`);
  // 先把已知昵称换成公开问答用的假名（present），再兜住表外的名字引用，最后去账号；零宽字符先拿掉，免得挡住后面的规则。
  const named = maskNameReferences(present ? present(held) : held);
  const text = qaPublicText(stripContacts(dotEmails(named))).replace(/\ue000(\d+)\ue001/g, (_, i) => years[Number(i)] ?? "");
  if (!text || hasForbiddenIdentity(text)) return undefined;
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max).join("").replace(/\s+$/, "")}…`;
}

/** 出处只能是公开问答或公开答案的规范地址，不收外部链接、查询参数和其他路径。 */
export const isPublicSourcePath = (path) => typeof path === "string" && (QA_CANONICAL_PATH.test(path) || ENTRY_CANONICAL_PATH.test(path));

function parseJson(raw) {
  if (raw && typeof raw === "object") return raw;
  try { const parsed = JSON.parse(String(raw)); return parsed && typeof parsed === "object" ? parsed : undefined; } catch { return undefined; }
}

/**
 * #1210 的 weekly_picks 一行（week、status、draft 的 JSON、generated_at）变成公开的一周。
 * draft 是 { title, intro, items: [{ title, summary, url, askedOn }] }，url 就是出处路径，askedOn 就是条目日期。
 * 标题过不了扫描时返回 undefined（这一周当作不存在）；导语过不了就留空；条目过不了或没有合法出处的丢掉，剩 0 条就是空周。
 * `present` 是文字到文字的函数（公开问答用的昵称假名化）；草稿里的文字都先过它。
 * 只展示 status = published 的行，别的状态由调用方的 SQL 排除，这里再核一次。
 */
export function weeklyView(row, present) {
  if (!row || row.status !== PUBLIC_STATUS || !isWeekDay(row.week)) return undefined;
  const draft = parseJson(row.draft);
  if (!draft) return undefined;
  const title = safeText(draft.title, TITLE_MAX, present);
  if (!title) return undefined;
  const items = [];
  for (const raw of (Array.isArray(draft.items) ? draft.items : []).slice(0, ITEMS_MAX)) {
    if (!raw || typeof raw !== "object" || !isPublicSourcePath(raw.url)) continue;
    const itemTitle = safeText(raw.title, TITLE_MAX, present);
    if (!itemTitle) continue;
    const summary = raw.summary == null || raw.summary === "" ? "" : safeText(raw.summary, SUMMARY_MAX, present);
    if (summary === undefined) continue;
    const date = isWeekDay(raw.askedOn) ? raw.askedOn : undefined;
    items.push({ title: itemTitle, summary, path: raw.url, ...(date ? { date } : {}) });
  }
  const week = row.week;
  const generated = typeof row.generated_at === "string" && /^\d{4}-\d{2}-\d{2}/.test(row.generated_at) ? row.generated_at.slice(0, 10) : undefined;
  return { week, weekEnd: weekEnd(week), title, intro: safeText(draft.intro, INTRO_MAX, present) ?? "", items, ...(generated ? { generatedAt: generated } : {}) };
}

/** 页面从公开接口读到的一周，渲染前再过一遍同样的清洗和扫描。接口出了问题也不会把禁止的内容写进 HTML。 */
export function rescanView(view) {
  if (!view || typeof view !== "object") return undefined;
  return weeklyView({ week: view.week, status: PUBLIC_STATUS, draft: { title: view.title, intro: view.intro, items: Array.isArray(view.items) ? view.items.map((i) => i && typeof i === "object" ? { title: i.title, summary: i.summary, url: i.path, askedOn: i.date } : i) : [] }, generated_at: view.generatedAt });
}

/** 周列表里的一行，同样再过一遍。 */
export function rescanListItem(item) {
  if (!item || typeof item !== "object" || !isWeekDay(item.week)) return undefined;
  const title = safeText(item.title, TITLE_MAX);
  if (!title) return undefined;
  const count = Number.isSafeInteger(item.count) && item.count >= 0 && item.count <= ITEMS_MAX ? item.count : 0;
  return { week: item.week, weekEnd: weekEnd(item.week), title, intro: item.intro == null ? "" : safeText(item.intro, INTRO_MAX) ?? "", count, path: weeklyPath(item.week) };
}

/** 周列表里的一行：同一个 view 的概要。 */
export const weeklyListItem = (view) => ({ week: view.week, weekEnd: view.weekEnd, title: view.title, intro: view.intro, count: view.items.length, path: weeklyPath(view.week) });

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const STYLE = 'style="max-width:40rem;margin:2rem auto;padding:0 1.25rem;font:18px/1.7 sans-serif;color:#1c1915"';
export const EMPTY_WEEK_TEXT = "这一周还没有可公开的精选。";
export const EMPTY_LIST_TEXT = "还没有发布过每周精选。";
const range = (week, end) => `${week} – ${end}`;

export function weeklyArticle(view) {
  let out = `<article id="weekly-ssr" ${STYLE}><p><a href="${WEEKLY_LIST_PATH}">每周精选</a></p><h1 style="font-size:1.6rem;line-height:1.35">${esc(view.title)}</h1><p><time datetime="${view.week}">${esc(range(view.week, view.weekEnd))}</time>${view.generatedAt ? `，生成于 <time datetime="${view.generatedAt}">${view.generatedAt}</time>` : ""}</p>`;
  if (view.intro) out += `<p>${esc(view.intro)}</p>`;
  if (!view.items.length) return `${out}<p>${EMPTY_WEEK_TEXT}</p></article>`;
  out += "<ol>";
  for (const item of view.items) {
    out += `<li><h2 style="font-size:1.2rem"><a href="${esc(item.path)}">${esc(item.title)}</a></h2>${item.summary ? `<p>${esc(item.summary)}</p>` : ""}${item.date ? `<p><time datetime="${item.date}">${item.date}</time></p>` : ""}</li>`;
  }
  return `${out}</ol></article>`;
}

export function weeklyListArticle(list) {
  let out = `<article id="weekly-ssr" ${STYLE}><h1 style="font-size:1.6rem;line-height:1.35">每周精选</h1><p>每周从已公开的问答里挑出值得看的几条，每条都能回到原文。</p>`;
  if (!list.length) return `${out}<p>${EMPTY_LIST_TEXT}</p></article>`;
  out += "<ol>";
  for (const week of list) {
    out += `<li><h2 style="font-size:1.2rem"><a href="${esc(week.path)}">${esc(week.title)}</a></h2><p><time datetime="${week.week}">${esc(range(week.week, week.weekEnd))}</time>，${week.count} 条</p>${week.intro ? `<p>${esc(week.intro)}</p>` : ""}</li>`;
  }
  return `${out}</ol></article>`;
}

/** JSON-LD 放进 <script> 里：把 < 和行分隔符转义，数据里的字符串不能提前结束标签。 */
export function jsonLdScript(data) {
  const body = JSON.stringify(data).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
  return `<script type="application/ld+json">${body}</script>`;
}

const absolute = (origin, path) => `${origin}${path}`;

/** 一周：CollectionPage，mainEntity 是 ItemList，每个 ListItem 就是页面上看得到的那条（名字、简介、出处）。没有作者。 */
export function weeklyJsonLd(view, origin) {
  const url = absolute(origin, weeklyPath(view.week));
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: view.title,
    ...(view.intro ? { description: view.intro } : {}),
    url,
    inLanguage: "zh-CN",
    isPartOf: { "@type": "CollectionPage", name: "每周精选", url: absolute(origin, WEEKLY_LIST_PATH) },
    temporalCoverage: `${view.week}/${view.weekEnd}`,
    ...(view.generatedAt ? { datePublished: view.generatedAt } : {}),
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: view.items.length,
      itemListOrder: "https://schema.org/ItemListUnordered",
      itemListElement: view.items.map((item, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: item.title,
        ...(item.summary ? { description: item.summary } : {}),
        url: absolute(origin, item.path),
      })),
    },
  };
}

export function weeklyListJsonLd(list, origin) {
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: "每周精选",
    url: absolute(origin, WEEKLY_LIST_PATH),
    inLanguage: "zh-CN",
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: list.length,
      itemListElement: list.map((week, i) => ({ "@type": "ListItem", position: i + 1, name: week.title, ...(week.intro ? { description: week.intro } : {}), url: absolute(origin, week.path) })),
    },
  };
}

const descriptionOf = (view) => {
  const text = view.intro || (view.items.length ? view.items.map((item) => item.title).join("；") : EMPTY_WEEK_TEXT);
  const chars = [...text];
  return chars.length <= 120 ? text : `${chars.slice(0, 120).join("").replace(/\s+$/, "")}…`;
};

/** applyQaDocument 的入参。`origin` 为空（拿不到 https 站点源）时不写 JSON-LD，因为它的地址必须是绝对的。 */
export function weeklyDocument(view, canonical, origin, noindex) {
  return {
    title: `${view.title} · 夹夹`,
    description: descriptionOf(view),
    canonical,
    article: weeklyArticle(view),
    ogType: "website",
    ...(origin ? { jsonLd: jsonLdScript(weeklyJsonLd(view, origin)) } : {}),
    noindex: Boolean(noindex),
  };
}

export function weeklyListDocument(list, canonical, origin, noindex) {
  return {
    title: "每周精选 · 夹夹",
    description: list.length ? "每周从已公开的问答里挑出值得看的几条。" : EMPTY_LIST_TEXT,
    canonical,
    article: weeklyListArticle(list),
    ogType: "website",
    ...(origin ? { jsonLd: jsonLdScript(weeklyListJsonLd(list, origin)) } : {}),
    noindex: Boolean(noindex),
  };
}
