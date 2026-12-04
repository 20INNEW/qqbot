/**
 * 知识缺口信号里的合成测试词（#1658）。
 * 真实问法留下；连续四个 z 的探针，以及没有汉字的超长随机串丢掉。
 * 网页搜索、MCP 指定分组的零结果、umami 周脚本和周榜读取用同一条规则。
 */
import { redactTerm } from '../analytics/umami-summary.js';

export interface GapIgnore {
  /** 额外丢掉的精确词，已经按 redactTerm 规范化。 */
  extra?: readonly string[];
  /** false：关掉内置规则（KNOWLEDGE_GAP_IGNORE=off）。默认开。 */
  synthetic?: boolean;
}

const HAN = /\p{Script=Han}/u;
const ZRUN = /z{4,}/;

/**
 * 明显的合成测试词。连续四个及以上 z（zzzznonexistentxyz 这一类）；
 * 或者没有汉字、没有空格、只由字母数字组成、不少于 24 个字符、元音占比低于两成，
 * 并且要么带数字，要么不同字符不少于一半。同一个字符重复（截断到 40 字的探针）不是随机串。
 */
export function syntheticGapTerm(text: string): boolean {
  const term = text.normalize('NFKC').toLowerCase();
  if (ZRUN.test(term)) return true;
  if (HAN.test(term) || /\s/u.test(term)) return false;
  const chars = [...term];
  if (!/^[a-z0-9]+$/.test(term) || chars.length < 24) return false;
  const vowels = term.match(/[aeiou]/g)?.length ?? 0;
  if (vowels / chars.length >= 0.2) return false;
  const unique = new Set(chars).size;
  if (unique === 1) return false;
  return /\d/.test(term) || unique / chars.length >= 0.5;
}

export function ignoredGapTerm(text: string, options: GapIgnore = {}): boolean {
  if (options.synthetic !== false && syntheticGapTerm(text)) return true;
  return (options.extra ?? []).includes(text);
}

/** `KNOWLEDGE_GAP_IGNORE=off` 关掉内置规则；否则是逗号分隔的额外精确词。没设就只用内置规则。 */
export function gapIgnoreFromEnv(env: { KNOWLEDGE_GAP_IGNORE?: string } | undefined): GapIgnore {
  const raw = typeof env?.KNOWLEDGE_GAP_IGNORE === 'string' ? env.KNOWLEDGE_GAP_IGNORE.trim() : '';
  if (raw.toLowerCase() === 'off') return { synthetic: false };
  const extra = raw.split(',').map((part) => redactTerm(part)).filter((part): part is string => !!part);
  return extra.length ? { extra } : {};
}
