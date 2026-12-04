/**
 * 后台「MCP」卡片和周报小节共用的只读汇总（#1541）。只读 mcp_usage_daily（0069），不新增存储。
 * 输出里没有 client 标识、查询词或内容 id，只有计数。
 */
import type { SqlDb } from '../db/sql.js';
import { incrementCounter } from '../db/rate-counters.js';

export const MCP_USAGE_BASIS = '2026-11-02';
export const MCP_TIERS = ['account', 'member'] as const;
/** #1296 之前的历史层；有数据时作为单独一行出现，让层级合计等于总数。 */
export const MCP_LEGACY_TIER = 'anonymous';

export interface McpToolUsage {
  tool: string;
  calls: number;
  zeroResults: number;
  /** 零结果数 / 调用数，保留一位小数的百分比；没有调用时为 null。 */
  zeroRate: number | null;
}
export interface McpTierUsage { tier: string; calls: number; zeroResults: number; contentReturns: number; activeClients: number }
export interface McpWindow {
  days: number;
  from: string;
  to: string;
  /** 当窗内至少一次成功取得内容（content_returns > 0）的去重客户端数，跨工具、跨层级、跨日只算一次。 */
  activeClients: number;
  /** 只出现在 #1296 之前历史行里的 anonymous 层，单独报告，不与账号相加。 */
  legacyAnonymousClients: number;
  calls: number;
  zeroResults: number;
  zeroRate: number | null;
  tools: McpToolUsage[];
  tiers: McpTierUsage[];
}
export interface McpUsageView {
  basis: string;
  /** UTC 日期，和 MCP 日额度同一天。 */
  asOf: string;
  windows: { week: McpWindow; month: McpWindow };
  /** 限流次数没有计数（被拒绝的请求不写库）；这里明说，不显示 0。 */
  rateLimited: null;
}

export function utcDay(t: number): string { return new Date(t).toISOString().slice(0, 10); }
function shift(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
function rate(zero: number, calls: number): number | null {
  return calls > 0 ? Math.round((zero / calls) * 1000) / 10 : null;
}
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** 窗口 [to-days+1, to]，含两端。 */
export async function readMcpWindow(sql: SqlDb, to: string, days: number): Promise<McpWindow> {
  const from = shift(to, -(days - 1));
  const active = await sql.prepare(
    `SELECT COUNT(DISTINCT CASE WHEN tier <> 'anonymous' THEN client END) AS accounts,
            COUNT(DISTINCT CASE WHEN tier = 'anonymous' THEN client END) AS legacy
       FROM mcp_usage_daily WHERE day >= ? AND day <= ? AND content_returns > 0`,
  ).bind(from, to).first<{ accounts: number; legacy: number }>();
  const tools = await sql.prepare(
    `SELECT tool, SUM(calls) AS calls, SUM(zero_results) AS zero_results
       FROM mcp_usage_daily WHERE day >= ? AND day <= ? GROUP BY tool ORDER BY SUM(calls) DESC, tool LIMIT 50`,
  ).bind(from, to).all<{ tool: string; calls: number; zero_results: number }>();
  // 总数单独查，不受按工具 LIMIT 50 截断影响（工具超过 50 个时也不少算）。
  const totals = await sql.prepare(
    `SELECT SUM(calls) AS calls, SUM(zero_results) AS zero_results FROM mcp_usage_daily WHERE day >= ? AND day <= ?`,
  ).bind(from, to).first<{ calls: number; zero_results: number }>();
  const tiers = await sql.prepare(
    `SELECT tier, SUM(calls) AS calls, SUM(zero_results) AS zero_results, SUM(content_returns) AS content_returns,
            COUNT(DISTINCT CASE WHEN content_returns > 0 THEN client END) AS active
       FROM mcp_usage_daily WHERE day >= ? AND day <= ? GROUP BY tier`,
  ).bind(from, to).all<{ tier: string; calls: number; zero_results: number; content_returns: number; active: number }>();
  const toolRows = tools.map((r) => ({ tool: String(r.tool), calls: n(r.calls), zeroResults: n(r.zero_results), zeroRate: rate(n(r.zero_results), n(r.calls)) }));
  // 总调用数含历史 anonymous 行，等于各层级之和。
  const calls = n(totals?.calls);
  const zeroResults = n(totals?.zero_results);
  const byTier = new Map(tiers.map((r) => [String(r.tier), r]));
  return {
    days, from, to,
    activeClients: n(active?.accounts),
    legacyAnonymousClients: n(active?.legacy),
    calls, zeroResults, zeroRate: rate(zeroResults, calls),
    tools: toolRows,
    tiers: [...MCP_TIERS, ...[...byTier.keys()].filter((k) => !(MCP_TIERS as readonly string[]).includes(k)).sort()]
      .filter((tier) => (MCP_TIERS as readonly string[]).includes(tier) || n(byTier.get(tier)?.calls) > 0)
      .map((tier) => {
        const r = byTier.get(tier);
        return { tier, calls: n(r?.calls), zeroResults: n(r?.zero_results), contentReturns: n(r?.content_returns), activeClients: n(r?.active) };
      }),
  };
}

export async function readMcpUsage(sql: SqlDb, now: number): Promise<McpUsageView> {
  const asOf = utcDay(now);
  return {
    basis: MCP_USAGE_BASIS, asOf, rateLimited: null,
    windows: { week: await readMcpWindow(sql, asOf, 7), month: await readMcpWindow(sql, asOf, 30) },
  };
}

/** 周报用：上一个完整的 UTC 周（周一到周日）。date 是该周内任一天，默认上周。 */
export function lastFullWeek(now: number, date?: string): { from: string; to: string } {
  const base = date ?? shift(utcDay(now), -7);
  const dow = (new Date(`${base}T00:00:00Z`).getUTCDay() + 6) % 7;
  const from = shift(base, -dow);
  return { from, to: shift(from, 6) };
}

/** Skill 下载（#1619）。只按三条固定路径计次，不存 User-Agent、IP 或账号。day 是 UTC，和 MCP 用量同一天界。 */
export const SKILL_DOWNLOAD_PATHS = [
  '/.well-known/agent-skills/index.json',
  '/.well-known/agent-skills/jiajia/SKILL.md',
  '/.well-known/agent-skills/jiajia.zip',
] as const;
export const SKILL_DOWNLOAD_NAMESPACE = 'skill_download';
export const COUNT_SKILL_DOWNLOAD_SQL = `INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at)
VALUES ('skill_download', ?, ?, 1, NULL, 0)
ON CONFLICT(namespace, subject, window) DO UPDATE SET count = rate_counters.count + 1`;

export async function recordSkillDownload(sql: SqlDb, path: string, at: number): Promise<void> {
  if (!(SKILL_DOWNLOAD_PATHS as readonly string[]).includes(path)) return;
  await incrementCounter(sql, {
    namespace: SKILL_DOWNLOAD_NAMESPACE,
    subject: path,
    window: utcDay(at),
    expiresAt: 0,
  });
}

export async function readSkillDownloads(sql: SqlDb, from: string, to: string): Promise<Record<string, number>> {
  const rows = await sql.prepare(
    `SELECT subject AS path, COALESCE(SUM(count), 0) AS count FROM rate_counters WHERE namespace = ? AND window >= ? AND window <= ? GROUP BY subject`,
  ).bind(SKILL_DOWNLOAD_NAMESPACE, from, to).all<{ path: string; count: number }>();
  const counts: Record<string, number> = Object.fromEntries(SKILL_DOWNLOAD_PATHS.map((path) => [path, 0]));
  for (const row of rows) if (row.path in counts) counts[String(row.path)] = n(row.count);
  return counts;
}

/** Ledger 周报的 Skill 下载一节：每条路径的次数，没有别的字段。 */
export function renderSkillDownloads(counts: Record<string, number>, from: string, to: string): string {
  const lines = [`## Skill 下载（${from} ～ ${to}，UTC）`, ''];
  for (const path of SKILL_DOWNLOAD_PATHS) lines.push(`- ${path}：${counts[path] ?? 0}`);
  return lines.join('\n') + '\n';
}

/** Ledger 周报的 MCP 一节：周活、调用数、零结果率、Top 工具。 */
export function renderMcpMarkdown(w: McpWindow, top = 5): string {
  const pct = (v: number | null) => (v === null ? '无调用' : `${v}%`);
  const lines = [
    `## MCP（${w.from} ～ ${w.to}，UTC）`, '',
    `- 周活客户端：${w.activeClients}（当周至少一次成功取得内容，去重，只记数）`,
    `- 调用数：${w.calls} · 零结果 ${w.zeroResults} · 零结果率 ${pct(w.zeroRate)}`,
    ...w.tiers.map((t) => `- 层级 ${t.tier}：调用 ${t.calls} · 零结果 ${t.zeroResults} · 周活 ${t.activeClients}`),
  ];
  if (w.legacyAnonymousClients > 0) lines.push(`- 历史匿名层周活（不与账号相加）：${w.legacyAnonymousClients}`);
  lines.push('- 限流次数：暂无计数');
  lines.push('', w.tools.length ? 'Top 工具：' : 'Top 工具：这一周没有调用。');
  for (const t of w.tools.slice(0, top)) lines.push(`- ${t.tool}：${t.calls} 次，零结果 ${t.zeroResults}（${pct(t.zeroRate)}）`);
  return lines.join('\n') + '\n';
}
