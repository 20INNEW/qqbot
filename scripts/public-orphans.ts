/**
 * 删掉原文已经不在的消息留下的公开行和审核行（#1042）。
 *
 *   pnpm exec tsx scripts/public-orphans.ts                                   staging，只读：各表要删几行和确认码
 *   pnpm exec tsx scripts/public-orphans.ts --ids <清单> [--ids …] [--from D --to D]  只看这些消息 / 这几天（UTC）
 *   pnpm exec tsx scripts/public-orphans.ts … --apply --confirm <确认码>      按 dry-run 的结果删，再核对一遍
 *   pnpm exec tsx scripts/public-orphans.ts --production --ids <清单> …       正式库：必须给 --ids
 *
 * 「原文不在」= D1 的 dashboard_messages 里没有这个 id。经 `npx wrangler d1 execute --remote` 读写（库名取自
 * gateway/wrangler.jsonc），要在登录了 wrangler 的机器上运行。输出只有表名和计数，没有 id 和正文。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertProductionDatabase, assertStagingDatabase, productionDatabaseName, stagingDatabaseName } from '../src/db/wrangler-db.js';
import { DELETE_ORDER, MAX_READ_CHARS, OrphanRefused, SHELL_CHARS, applyOrphans, parseIdList, planOrphans, type OrphanD1, type OrphanPlan, type OrphanSelection } from '../src/dashboard/public-orphans.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export interface OrphanArgs { production: boolean; apply: boolean; confirm?: string; idsFiles: string[]; from?: string; to?: string }

export function parseArgs(argv: readonly string[]): OrphanArgs {
  const out: OrphanArgs = { production: false, apply: false, idsFiles: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => { const v = argv[++i]; if (!v || v.startsWith('--')) throw new OrphanRefused(`${a} 后面要有值`); return v; };
    if (a === '--production') out.production = true;
    else if (a === '--apply') out.apply = true;
    else if (a === '--confirm') out.confirm = value();
    else if (a === '--ids') out.idsFiles.push(path.resolve(value()));
    else if (a === '--from') out.from = value();
    else if (a === '--to') out.to = value();
    else throw new OrphanRefused(`未知参数：${a}`);
  }
  if (out.production && !out.idsFiles.length) throw new OrphanRefused('正式库必须用 --ids 给出消息清单：正式库里有源站早年拷来、D1 没有对应 dashboard_messages 的公开行，不能按「不在库里」整库清');
  if (out.apply && !out.confirm) throw new OrphanRefused('--apply 要同时给 --confirm <确认码>：先不带 --apply 跑一次，看清各表计数');
  if (!out.apply && out.confirm) throw new OrphanRefused('--confirm 只和 --apply 一起用');
  return out;
}

function database(production: boolean): string {
  const jsonc = fs.readFileSync(path.join(root, 'gateway', 'wrangler.jsonc'), 'utf8');
  const name = production ? productionDatabaseName(jsonc) : stagingDatabaseName(jsonc);
  if (production) assertProductionDatabase(name); else assertStagingDatabase(name);
  return name;
}

function wrangler(args: string[]): string {
  const r = spawnSync('npx', ['wrangler', ...args], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
  // wrangler's own error line (SQL errors, login) helps; it carries no row data.
  if (r.status !== 0) {
    let line = '';
    try { const e = JSON.parse((r.stdout ?? '').slice((r.stdout ?? '').indexOf('{'))).error; line = [e?.text, ...(e?.notes ?? []).map((n: { text?: string }) => n.text)].filter(Boolean).join(' '); }
    catch { line = (r.stderr ?? '').split('\n').find(l => /error/i.test(l)) ?? ''; }
    throw new Error(`wrangler d1 execute 失败（检查 wrangler 登录和权限）：${line.replace(/\x1b\[[0-9;]*m/g, '').trim().slice(0, 300)}`);
  }
  return r.stdout ?? '';
}

/** `--file` with `--remote` returns no rows, so reads go through `--command` (content-ledger-d1.ts does the same). */
function wranglerD1(db: string, scratch: string): OrphanD1 {
  return {
    async select(sql) {
      if (SHELL_CHARS.test(sql) || sql.length > MAX_READ_CHARS) throw new Error('read statement unsafe for the command line');
      const command = process.platform === 'win32' ? `"${sql}"` : sql;
      const out = wrangler(['d1', 'execute', db, '--remote', '--json', '--command', command, '--config', 'gateway/wrangler.jsonc']);
      const parsed = JSON.parse(out.slice(out.indexOf('['))) as { results?: Record<string, unknown>[] }[];
      return parsed[0]?.results ?? [];
    },
    async write(sql) {
      const file = path.join(scratch, 'orphans.sql');
      fs.writeFileSync(file, sql, { mode: 0o600 });
      try { wrangler(['d1', 'execute', db, '--remote', '--yes', '--file', file, '--config', 'gateway/wrangler.jsonc']); }
      finally { fs.rmSync(file, { force: true }); }
    },
  };
}

export function report(plan: OrphanPlan, label: string): string[] {
  const lines = [`${label}：原文不在的消息 ${plan.messages} 条，引用了它们的精华 ${plan.knowledge} 条`];
  for (const table of DELETE_ORDER) if (plan.counts[table]) lines.push(`  ${table.padEnd(28)} ${plan.counts[table]}`);
  if (!DELETE_ORDER.some(t => plan.counts[t])) lines.push('  没有要删的行');
  if (plan.notOrphans) lines.push(`清单里 ${plan.notOrphans} 条不处理：原文还在，或者已经没有派生行`);
  if (plan.outOfRange || plan.undated) lines.push(`日期范围外 ${plan.outOfRange} 条，找不到日期 ${plan.undated} 条，不处理`);
  if (plan.questionKept || plan.answerKept) lines.push(`只有一半不在的问答：问题还在 ${plan.questionKept} 组，回答还在 ${plan.answerKept} 组。还在的那一条保留自己的行（见文档）`);
  return lines;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const db = database(args.production);
  const selection: OrphanSelection = {
    ...(args.idsFiles.length ? { ids: new Set(args.idsFiles.flatMap(file => [...parseIdList(fs.readFileSync(file, 'utf8'))])) } : {}),
    ...(args.from ? { from: args.from } : {}),
    ...(args.to ? { to: args.to } : {}),
  };
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'public-orphans-'));
  try {
    const d1 = wranglerD1(db, scratch);
    if (!args.apply) {
      const plan = await planOrphans(d1, selection);
      for (const line of report(plan, `${db}（只读）`)) console.log(line);
      if (DELETE_ORDER.some(t => plan.counts[t])) console.log(`确认码 ${plan.code}。核对后加 --apply --confirm ${plan.code} 执行（参数保持不变）。`);
      return;
    }
    const { deleted, after } = await applyOrphans(d1, selection, args.confirm!);
    for (const line of report(deleted, `${db}（已删）`)) console.log(line);
    for (const line of report(after, '删后再查')) console.log(line);
    if (DELETE_ORDER.some(t => after.counts[t])) { console.log('还有剩下的行（写到一半失败，或者删的同时又有任务写入）：重新 dry-run 再执行一次。'); process.exitCode = 1; }
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => {
    console.error(e instanceof OrphanRefused ? `停下：${e.message}` : e instanceof Error ? e.message.slice(0, 300) : 'public-orphans failed');
    process.exitCode = 1;
  });
}
