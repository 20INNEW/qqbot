/**
 * 零结果词（#1200）。词来自 umami 站内搜索事件，写入前已按 redactTerm 脱敏：
 * redactTerm 复用后台知识缺口页的 looksPrivate（NFKC、全角和中文数字、去分隔符后的手机号/QQ 号、邮箱、
 * at-dot 写法、微信号/wxid），命中的词整条丢弃，其余转小写、合并空白、截断到 40 字。合成测试词再丢掉（#1658）。写进周榜的输入表 knowledge_gap_signals
 * （0057_knowledge_gap_weekly，channel = search_zero）：周次、短语、次数，没有原文、号码、昵称。
 */
import { redactTerm } from '../analytics/umami-summary.js';
import { ignoredGapTerm, type GapIgnore } from './ignore.js';

export interface GapTerm { term: string; count: number }

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** 墨尔本周一（快照表 period=week 的 day 同口径）；入参已经是墨尔本日期。 */
export function weekOf(day: string): string {
  if (!DAY.test(day)) throw new Error('week 要从 YYYY-MM-DD 算');
  const t = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(t)) throw new Error('week 要从 YYYY-MM-DD 算');
  const dow = new Date(t).getUTCDay();
  return new Date(t - ((dow + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
}

/** 再过一遍脱敏、丢掉合成测试词、合并同词。传进来的词不信任：任何一条不合规就丢弃。 */
export function cleanTerms(terms: readonly GapTerm[], ignore?: GapIgnore): GapTerm[] {
  const merged = new Map<string, number>();
  for (const { term, count } of terms) {
    const t = redactTerm(term);
    if (!t || ignoredGapTerm(t, ignore) || !Number.isInteger(count) || count < 1) continue;
    merged.set(t, (merged.get(t) ?? 0) + count);
  }
  return [...merged].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([term, count]) => ({ term, count }));
}

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * 把 umami 的零结果词并入这一周的 search_zero 行：同词取较大的次数（Worker 实时写入的行不被删，同一周重跑结果一致）；
 * web_no_answer 和 web_partial_miss 行不动（#1505、#1694）。
 */
export function gapWeekSql(week: string, terms: readonly GapTerm[], ignore?: GapIgnore): string {
  if (!DAY.test(week) || weekOf(week) !== week) throw new Error('week 要是周一的日期');
  const rows = cleanTerms(terms, ignore);
  let sql = '';
  for (const r of rows) sql += `INSERT INTO knowledge_gap_signals (week, channel, text, n) VALUES (${lit(week)}, 'search_zero', ${lit(r.term)}, ${r.count}) ON CONFLICT(week, channel, text) DO UPDATE SET n = MAX(n, excluded.n);\n`;
  return sql;
}
