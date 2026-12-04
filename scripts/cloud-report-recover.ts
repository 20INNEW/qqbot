/**
 * #944: 云上群报告的恢复。
 * 一个窗口在生成报告之前就失败了（`cloud_report_runs.status = failed`，没有报告 id、没有发布），并且发送账本里没有它的行，
 * 就可以把它重新打开，再重启同一个 Workflow 实例。下一次生成会把旧的覆盖断点另存一份、从头做覆盖摘要。
 *
 * 默认只读：打印这个窗口的状态码，不改任何东西。加 `--verified-no-delivery --apply` 才改：
 * 一条带全部条件的 UPDATE（条件不满足就改 0 行，脚本停下），然后 `wrangler workflows instances restart`。
 * 输出只有窗口、状态、原因码和计数，没有群号、正文或报告 id。生产也能用，但只由维护者执行。
 *
 *   pnpm exec tsx scripts/cloud-report-recover.ts --env staging --kind weekly --from 2026-10-12 --to 2026-10-18
 *   pnpm exec tsx scripts/cloud-report-recover.ts --env staging --kind weekly --from 2026-10-12 --to 2026-10-18 --verified-no-delivery --apply
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recoverRunSql } from '../src/dashboard/cloud-reports.js';
import { instanceId } from '../reports/lib/machine.js';

type Env = 'staging' | 'production';
export const TARGETS: Record<Env, { database: string; workflow: string; envArgs: string[] }> = {
  staging: { database: 'qqbot-database-staging', workflow: 'qqbot-report-workflow-staging', envArgs: [] },
  production: { database: 'qqbot-database', workflow: 'qqbot-report-workflow', envArgs: ['--env', 'production'] },
};

export interface RecoverArgs { env: Env; kind: 'daily' | 'weekly'; from: string; to: string; apply: boolean; verified: boolean }

export function parseArgs(argv: string[]): RecoverArgs {
  const value = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const env = value('--env'), kind = value('--kind'), from = value('--from'), to = value('--to');
  if (env !== 'staging' && env !== 'production') throw new Error('--env 只能是 staging 或 production');
  if (kind !== 'daily' && kind !== 'weekly' || !from || !to) throw new Error('要 --kind daily|weekly --from YYYY-MM-DD --to YYYY-MM-DD');
  instanceId(kind, from, to);
  return { env, kind, from, to, apply: argv.includes('--apply'), verified: argv.includes('--verified-no-delivery') };
}

/** The read-only queries: the run's status codes and the send ledger's rows for the window. Literal key (validated). */
export function stateSql(windowKey: string): string {
  recoverRunSql(windowKey, new Date(0).toISOString());
  return `SELECT status, reason, report_id IS NOT NULL AS has_report, published, updated_at, CASE WHEN delivery_state IS NOT NULL THEN 1 ELSE 0 END AS deliveries FROM cloud_report_runs WHERE window_key = '${windowKey}'`;
}

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function wrangler(args: string[]): { ok: boolean; out: string } {
  const result = spawnSync('npx', ['wrangler', ...args], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' });
  return { ok: result.status === 0, out: `${result.stdout ?? ''}` };
}

/**
 * One statement through `wrangler d1 execute --command`; the first result set. (`--file` with `--remote` returns no
 * rows.) The statement is built from validated literals only and goes through the shell in double quotes, so it must
 * not contain characters a shell would read.
 */
function d1(env: Env, sql: string): { results: Record<string, unknown>[]; changes: number } {
  if (/["$`%!\\]/.test(sql)) throw new Error('statement has shell characters');
  const t = TARGETS[env];
  const { ok, out } = wrangler(['d1', 'execute', t.database, '--remote', '--json', '--command', `"${sql}"`, '--config', 'group-agent/wrangler.jsonc', ...t.envArgs]);
  if (!ok) throw new Error('wrangler d1 execute 失败（检查登录和权限）');
  const parsed = JSON.parse(out.slice(out.indexOf('['))) as { results?: Record<string, unknown>[]; meta?: { changes?: number } }[];
  return { results: parsed[0]?.results ?? [], changes: Number(parsed[0]?.meta?.changes ?? 0) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const key = instanceId(args.kind, args.from, args.to);
  const state = d1(args.env, stateSql(key)).results[0];
  console.log(JSON.stringify({ env: args.env, window: key, run: state ?? null }));
  if (!args.apply) { console.log('只读：没有改动。核对群历史后加 --verified-no-delivery --apply 执行。'); return; }
  if (!args.verified) throw new Error('--apply 要同时给 --verified-no-delivery：先在群历史里确认这个窗口什么都没发出去');
  const { changes } = d1(args.env, recoverRunSql(key, new Date().toISOString()));
  if (changes !== 1) throw new Error('没有改动：窗口不是 failed、已经有报告或已发布，或发送账本里有它的行。请用 wrangler d1 execute 查云库报告表与发送账本人工核对');
  console.log(JSON.stringify({ window: key, reopened: true }));
  const restart = wrangler(['workflows', 'instances', 'restart', TARGETS[args.env].workflow, key]);
  if (!restart.ok) throw new Error(`窗口已重新打开，但重启实例失败。确认实例还在（保留 30 天）后再执行：npx wrangler workflows instances restart ${TARGETS[args.env].workflow} ${key}`);
  console.log(JSON.stringify({ window: key, restarted: true }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
}
