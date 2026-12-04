/**
 * 网站使用记录的每日核心数和每周汇总（#438）。
 *
 *   pnpm exec tsx scripts/analytics-weekly.ts day  [--date YYYY-MM-DD] [--json out.json]   当天（默认今天到现在）
 *   pnpm exec tsx scripts/analytics-weekly.ts week [--date YYYY-MM-DD] [--json out.json]   周一到周日（默认上一个完整周）
 *
 * 由 Claude 项目的「夹夹每晚日报」定时任务调用：每天把 day 的输出写进开发日报的数据小节，周一再把
 * week 的输出写进 Notion。Markdown 打到标准输出，--json 另存一份给管理后台（#265）。
 *
 * 需要 UMAMI_URL、UMAMI_USERNAME、UMAMI_PASSWORD（umami 只读账号）。缺任何一个就报错退出，不出空汇总。
 * UMAMI_WEBSITE_ID 默认是正式站。ANALYTICS_EXCLUDE_ACCOUNTS 是逗号分隔的账号 id（内部测试账号），
 * 这些账号的事件不计入任何数字。
 *
 * ANALYTICS_SNAPSHOT_DATABASE 是 D1 库名时，把同一份汇总 upsert 进 analytics_snapshots（#1092）。
 * 没设时仍写出 --json 和标准输出，并在标准错误说明快照没写入，退出码 0。
 * --snapshot（#1661）是仓库定时任务：没设库名则退出码 1，不能把没写入当成成功。
 * day 且没给 --date 时写上一个完整的墨尔本日。--if-due 在不是墨尔本周一时退出 0（仍先检查库名）。
 * ANALYTICS_SNAPSHOT_LOCAL=1 时用 wrangler --local，否则 --remote。ANALYTICS_SNAPSHOT_ENV=staging 才加 --env staging。
 * 写入失败则退出码 1。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gapIgnoreFromEnv } from '../src/knowledge-gap/ignore.js';
import { gapWeekSql, weekOf } from '../src/knowledge-gap/weekly.js';
import { lastFullWeek, readMcpWindow, readSkillDownloads, renderMcpMarkdown, renderSkillDownloads } from '../src/mcp/usage-stats.js';
import type { SqlDb, SqlStatement, SqlValue } from '../src/db/sql.js';
import { SnapshotTargetError, assertSnapshotTarget, scheduledSnapshotDay, scheduledWeekDue, snapshotD1Args, snapshotDatabaseName, snapshotUpsertSql } from '../src/analytics/snapshot.js';
import {
  MissingCredentials, REPORT_TIME_ZONE, collectRows, renderMarkdown, reportRange, snapshotFromSummary, snapshotNoteForRange, summarize, umamiConfig, umamiSource, type Period,
} from '../src/analytics/umami-summary.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function runSql(name: string, label: string, sqlText: string): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analytics-snapshot-'));
  const file = path.join(dir, 'snapshot.sql');
  fs.writeFileSync(file, sqlText, { mode: 0o600 });
  try {
    const args = snapshotD1Args(process.env, { file });
    if (args[3] !== name) throw new Error(`${label}库名不一致`);
    const r = spawnSync('npx', args, {
      cwd: root, encoding: 'utf8', shell: process.platform === 'win32',
    });
    if (r.status !== 0) throw new Error(`${label}写入失败（退出码 ${r.status ?? '无'}）`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** #1200: 周表只在 week 周期写：词、次数、周次。 */
function writeGapTerms(summary: ReturnType<typeof summarize>): void {
  if (summary.period !== 'week') return;
  const name = snapshotDatabaseName(process.env);
  if (!name) return;
  const week = weekOf(summary.from);
  const sqlText = gapWeekSql(week, summary.search.zeroTerms.map((t) => ({ term: t.term, count: t.count })), gapIgnoreFromEnv(process.env));
  if (!sqlText.trim()) {
    console.error(`零结果词周表 ${week} 没有要写入的词。`);
    return;
  }
  runSql(name, '零结果词周表', sqlText);
  console.error(`零结果词周表已写入 ${week}。`);
}

function writeSnapshot(row: ReturnType<typeof snapshotFromSummary>): void {
  const name = snapshotDatabaseName(process.env);
  if (!name) {
    console.error(values.json
      ? '未设置 ANALYTICS_SNAPSHOT_DATABASE，JSON 已写出，D1 快照未写入。'
      : '未设置 ANALYTICS_SNAPSHOT_DATABASE，D1 快照未写入。');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analytics-snapshot-'));
  const file = path.join(dir, 'snapshot.sql');
  fs.writeFileSync(file, snapshotUpsertSql(row), { mode: 0o600 });
  try {
    const r = spawnSync('npx', snapshotD1Args(process.env, { file }), {
      cwd: root, encoding: 'utf8', shell: process.platform === 'win32',
    });
    if (r.status !== 0) throw new Error(`D1 快照写入失败（退出码 ${r.status ?? '无'}）`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.error(`D1 快照已写入 ${row.period} ${row.day}。`);
}

/** #1541: 只读查询经 wrangler d1 execute --json；绑定值只可能是校验过的日期和数字，直接内联。 */
function wranglerReadDb(name: string): SqlDb {
  const lit = (v: SqlValue) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`);
  const run = (text: string): Record<string, SqlValue>[] => {
    const args = snapshotD1Args(process.env, { command: text });
    if (args[3] !== name) throw new Error('周报 D1 库名不一致');
    const r = spawnSync('npx', args, {
      cwd: root, encoding: 'utf8', shell: process.platform === 'win32',
    });
    if (r.status !== 0) throw new Error(`周报 D1 读取失败（退出码 ${r.status ?? '无'}）`);
    return (JSON.parse(r.stdout) as { results: Record<string, SqlValue>[] }[])[0]?.results ?? [];
  };
  const fill = (text: string, vals: SqlValue[]) => { const q = [...vals]; return text.replace(/\?/g, () => lit(q.shift() ?? null)); };
  const stmt = (text: string, vals: SqlValue[] = []): SqlStatement => ({
    bind: (...v) => stmt(text, v),
    all: async <T,>() => run(fill(text, vals)) as T[],
    first: async <T,>() => (run(fill(text, vals))[0] ?? null) as T | null,
    run: async () => { throw new Error('read only'); },
  });
  return { prepare: (text) => stmt(text), batch: async () => { throw new Error('read only'); } };
}

/** #1619: 周报的 Skill 下载一节。表还没迁移时只在标准错误说明，不拖垮 MCP 一节。 */
async function skillSection(summary: ReturnType<typeof summarize>): Promise<string> {
  if (summary.period !== 'week') return '';
  const name = snapshotDatabaseName(process.env);
  if (!name) return '';
  try {
    const { from, to } = lastFullWeek(Date.now(), summary.from);
    return '\n' + renderSkillDownloads(await readSkillDownloads(wranglerReadDb(name), from, to), from, to);
  } catch (e) {
    console.error(`Skill 下载一节未生成：${(e as Error).message}`);
    return '';
  }
}

/** #1541: 周报的 MCP 一节。没有设库名时不出这一节；读取失败只在标准错误说明，不拖垮 umami 汇总。 */
async function mcpSection(summary: ReturnType<typeof summarize>): Promise<string> {
  if (summary.period !== 'week') return '';
  const name = snapshotDatabaseName(process.env);
  if (!name) return '';
  try {
    const { to } = lastFullWeek(Date.now(), summary.from);
    return '\n' + renderMcpMarkdown(await readMcpWindow(wranglerReadDb(name), to, 7));
  } catch (e) {
    console.error(`MCP 一节未生成：${(e as Error).message}`);
    return '';
  }
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    date: { type: 'string' }, json: { type: 'string' },
    snapshot: { type: 'boolean' }, 'if-due': { type: 'boolean' },
  },
});
const period = positionals[0] as Period;
class Stop extends Error {}
class Skip extends Error {}

try {
  if (period !== 'day' && period !== 'week') throw new Stop('用法：analytics-weekly.ts day|week [--date YYYY-MM-DD] [--json out.json] [--snapshot] [--if-due]');
  if (values.date && !/^\d{4}-\d{2}-\d{2}$/.test(values.date)) throw new Stop('--date 要写成 YYYY-MM-DD');
  if (values.snapshot || values['if-due']) {
    assertSnapshotTarget(process.env);
    if (values['if-due'] && !scheduledWeekDue(Date.now())) throw new Skip('今天不是墨尔本周一，不写周快照。');
  }
  const config = umamiConfig(process.env);
  const date = values.date ?? (values.snapshot && period === 'day' ? scheduledSnapshotDay(Date.now()) : undefined);
  const range = reportRange(period, Date.now(), REPORT_TIME_ZONE, date);
  const rows = await collectRows(await umamiSource(config), range.startAt, range.endAt);
  const excludeAccounts = (process.env.ANALYTICS_EXCLUDE_ACCOUNTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const summary = summarize(rows, { period, from: range.from, to: range.to, excludeAccounts });
  if (values.json) fs.writeFileSync(values.json, JSON.stringify(summary, null, 2) + '\n');
  writeSnapshot(snapshotFromSummary(summary, {
    writtenAt: new Date().toISOString(),
    note: snapshotNoteForRange(range.endAt, range.to, REPORT_TIME_ZONE),
  }));
  writeGapTerms(summary);
  process.stdout.write(renderMarkdown(summary) + await mcpSection(summary) + await skillSection(summary));
} catch (e) {
  if (e instanceof Skip) {
    console.error(e.message);
    process.exit(0);
  }
  if (e instanceof SnapshotTargetError) {
    console.error(e.message);
    process.exit(1);
  }
  const known = e instanceof MissingCredentials || e instanceof Stop;
  console.error(known ? (e as Error).message : `汇总失败：${(e as Error).message}`);
  process.exit(known ? 2 : 1);
}
