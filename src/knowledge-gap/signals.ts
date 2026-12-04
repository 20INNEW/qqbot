/**
 * 知识缺口周榜的输入（#1505）：Worker 在请求里直接写 knowledge_gap_signals（0057），不再只靠离线脚本。
 * 渠道：search_zero（/search 三节全空，以及 MCP 不走合并搜索时的零结果）、web_no_answer（网页问夹夹 no_answer=1，#1200）、
 * web_partial_miss（回答里有一句站内没有，#1694）。群里的部分没答上不写这张表。
 * 写入前 redactTerm 脱敏（含邮箱/5 位以上数字/QQ 号等整条丢弃，其余小写截 40 字），再丢掉合成测试词（#1658）。
 * 表里只有周次、短语、次数。
 */
import type { SqlDb } from '../db/sql.js';
import { redactTerm } from '../analytics/umami-summary.js';
import { ignoredGapTerm, type GapIgnore } from './ignore.js';
import { weekOf } from './weekly.js';

export type SignalChannel = 'search_zero' | 'web_no_answer' | 'web_partial_miss';

/** 记一次信号：同周同词次数 +1，retrieved 取最大。被脱敏丢弃、是合成测试词或日期不合法返回 false，不抛。 */
export async function recordGapSignal(sql: SqlDb, input: { channel: SignalChannel; text: unknown; day: string; retrieved?: boolean; ignore?: GapIgnore }): Promise<boolean> {
  const text = redactTerm(input.text);
  if (!text || ignoredGapTerm(text, input.ignore)) return false;
  let week: string;
  try { week = weekOf(input.day); } catch { return false; }
  await sql.prepare(
    'INSERT INTO knowledge_gap_signals (week, channel, text, n, retrieved) VALUES (?,?,?,1,?) ON CONFLICT(week, channel, text) DO UPDATE SET n = n + 1, retrieved = MAX(retrieved, excluded.retrieved)',
  ).bind(week, input.channel, text, input.retrieved ? 1 : 0).run();
  return true;
}
