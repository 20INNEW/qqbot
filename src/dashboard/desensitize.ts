// No Node or config imports: the group Worker (#334) runs this same file.
import { filterOutput } from "../output-filter.js";
import { SECRET_KEY } from "./secret-key.js";
import { cueAttachedAt, maskDigitRuns, replaceLabeledIds, replaceQqIds } from "../redaction.js";

/**
 * dashboard 展示文本脱敏：在 guard.ts 现有的路径/凭据/token/邮箱过滤基础上，
 * 补充手机号、QQ 号的启发式屏蔽。这是正文自由文本的脱敏，结构化字段（真实 QQ 号）
 * 从不进入 dashboard 存储层——见 store.ts 的 pseudonymFor()。
 *
 * 已知局限（如实说明，不美化）：
 * - 手机号识别只覆盖中国大陆 1[3-9]xxxxxxxxx 11 位格式；国际号码/座机不识别。
 * - QQ 号识别是启发式（"qq"/"扣扣" 关键词附近的 5-11 位数字，或裸露的 6 位以上数字），
 *   会误伤订单号、价格、版本号等正常数字内容（假阳性），也可能漏掉不典型写法（假阴性）。
 * - 链接里的数字不做手机号/QQ 号判断（#204），只隐藏 token、phone、qq 这类查询参数的值。
 * - 无法识别图片、语音等非文本内容中的敏感信息（dashboard 目前只处理文本消息）。
 */

// Phones and QQ numbers are personal data in prose, not in links: a status id, an article number or a
// live room number is part of the address (#204). So links are cut out first and only secret or
// personal query values in them are hidden; the digit heuristics apply to the rest.
const PHONE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const QQ_KEYWORD_RE = /(?:qq|QQ|扣扣|Q Q)[号号码:：\s]{0,4}(\d{5,11})/g;
const BARE_DIGIT_RUN_RE = /\b\d{6,}\b/g;
const URL_RE = /https?:\/\/[^\s<>"'`，。！？；：、（）【】「」『』《》]+/gi;
const PERSONAL_PARAM = /^(?:phone|mobile|tel|qq|uin)$/i;

// Digit runs that are not identifiers (#1267): a dotted version (Python 3.12.10), a 第N号 ordinal, a port (端口 65535),
// a year range written with spaces (2020 - 2024 年) and a dotted date (2026.10.19). Only these pieces skip the digit masking,
// and only when no account cue (QQ, 微信, 手机号 …) is attached directly before them: after a cue they are a number. A dotted version has
// 3 groups: 4 groups is an IP address or a dotted phone number (203.0.113.45), never a version.
const NOT_AN_ID_RE = new RegExp([
  String.raw`(?<![\d.])\d{1,3}(?:\.\d{1,3}){2}(?![\d.]*\d)`,
  String.raw`第\s*\d{1,6}\s*号`,
  String.raw`(?:端口|port)\s*(?:号\s*)?[:：]?\s*\d{2,5}(?!\d)`,
  String.raw`(?<!\d)(?:19|20)\d{2}\s*[-~至到–—]\s*(?:(?:19|20)\d{2}|\d{2})(?!\d)`,
  String.raw`(?<![\d.])(?:19|20)\d{2}\.(?:0?[1-9]|1[0-2])\.(?:0?[1-9]|[12]\d|3[01])(?![\d.]*\d)`,
].join("|"), "gi");

// Only digits attached to the cue (separators between) count as cued (#1271): 「QQ 群里 2020-2024 年」 and 「微信小程序 2026-10-19 发布」 are not numbers.
// After a cue the piece is an ordinary number: hidden once it holds 5 or more digits (dates included), as the rest of the text is.
const maskCued = (piece: string) => piece.replace(/\d+(?:[^\d]+\d+)*/g, run => run.replace(/\D/g, "").length >= 5 ? "[数字]" : run);

function maskDigits(text: string): string {
  // The rule is src/redaction.ts (#1258): a QQ number in any written form, a digit run cut up by separators, a date kept. What
  // stays here is this store's output: [手机号], QQ[QQ号], [数字], and the long bare runs (20261019 too) hidden as before.
  const phoned = text.replace(PHONE_RE, "[手机号]").replace(QQ_KEYWORD_RE, () => "QQ[QQ号]");
  const masked = replaceLabeledIds(replaceQqIds(phoned, () => "QQ[QQ号]"), () => "[数字]");
  let out = "", last = 0, prevCued: boolean = false;
  for (const m of masked.matchAll(NOT_AN_ID_RE)) {
    // A piece that follows a cued piece with only spaces between (QQ 端口 8080 2026.10.19) is part of the same list of numbers.
    const cued: boolean = cueAttachedAt(masked, m.index) || (prevCued && /^\s*$/.test(masked.slice(last, m.index)));
    prevCued = cued;
    out += maskDigitRuns(masked.slice(last, m.index), "[数字]").replace(BARE_DIGIT_RUN_RE, "[数字]") + (cued ? maskCued(m[0]) : m[0]);
    last = m.index + m[0].length;
  }
  return out + maskDigitRuns(masked.slice(last), "[数字]").replace(BARE_DIGIT_RUN_RE, "[数字]");
}
const decoded = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch { return s; } };
function maskUrl(url: string): string {
  const q = url.indexOf("?");
  if (q === -1) return url;
  const hash = url.indexOf("#", q), end = hash === -1 ? url.length : hash;
  const params = url.slice(q + 1, end).split("&").map(pair => {
    const eq = pair.indexOf("=");
    if (eq <= 0) return pair;
    const name = decoded(pair.slice(0, eq));
    return SECRET_KEY.test(name) || PERSONAL_PARAM.test(name) ? `${pair.slice(0, eq)}=[已隐藏]` : pair;
  });
  return `${url.slice(0, q + 1)}${params.join("&")}${url.slice(end)}`;
}

export function desensitizeText(raw: string): string {
  let out = "", last = 0;
  for (const m of raw.matchAll(URL_RE)) {
    out += maskDigits(raw.slice(last, m.index)) + maskUrl(m[0]);
    last = m.index + m[0].length;
  }
  return filterOutput(out + maskDigits(raw.slice(last)));
}

/** The rule before #204, frozen: messages stored with it still pass the public projection's
 * integrity check, and scripts/dashboard-redesensitize.ts recognises them to rewrite. Do not change. */
export function legacyDesensitizeText(raw: string): string {
  let out = raw;
  out = out.replace(/1[3-9]\d{9}/g, "[手机号]");
  out = out.replace(/(?:qq|QQ|扣扣|Q Q)[号号码:：\s]{0,4}(\d{5,11})/g, () => "QQ[QQ号]");
  out = out.replace(/\b\d{6,11}\b/g, "[数字]");
  return filterOutput(out);
}

export const DESENSITIZATION_LIMITATIONS =
  "脱敏为启发式正则规则：手机号仅覆盖中国大陆 11 位号码；QQ 号/长数字串按 6 位以上数字统一屏蔽（会误伤订单号等正常数字，也可能有遗漏）；链接里的数字保留，只隐藏 token、手机号这类参数值；" +
  "邮箱/密钥/内部路径复用现有过滤规则；图片、语音等非文本内容不做识别。原始未脱敏文本仅保留在既有业务日志（data/sessions/）中，与本 dashboard 展示层物理隔离。";
