/**
 * 云端一条命令发版（#787，#1741）：检查 staging `/api/version`、跑预检查、快进推送 `production`、
 * 部署云上群生产 Worker，并触发方案 A 群公告。
 *
 *   pnpm release                      只检查并打印计划，不改任何东西
 *   pnpm release --yes                校验后推送 production、部署生产 Worker 并触发方案 A 群公告
 *   可选：--commit <sha>              指定目标（默认取 staging /api/version 返回的提交）
 *         --staging-url <url>         指定 staging 地址（默认 QQBOT_STAGING_VERSION_URL 或 https://staging.site.example/api/version）
 *         --skip-staging-check        跳过查询 staging /api/version（紧急恢复用）
 *         --skip-workers              跳过本地 wrangler deploy（交由 GitHub Actions release-deploy.yml 执行）
 *         --create                    `production` 分支还不存在时创建它（只在第一次用）
 *         --tag                       推送后用本机已登录的 gh 跑 scripts/ci/release-tag.mjs（幂等）
 *         --site-url <url>            方案 A 站点地址（默认 RELEASE_ANNOUNCE_SITE_URL / PUBLIC_SITE_URL / https://site.example）
 *         --group-id <id>             方案 A 目标群号（默认读 RELEASE_ANNOUNCE_GROUP 或 config.json）
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RELEASE_MANIFEST, releasesFromManifest, type Release } from '../src/release-note.js';
import {
  DEFAULT_STAGING_VERSION_URL,
  fetchStagingStatus,
  gitIn,
  planPromotion,
  type Git,
} from './promote-production.js';
import {
  announceCloudReleases,
  resolveGroupId,
  type AnnounceCloudResult,
} from './release-announce.js';
import { RELEASE_NOTES_DIR, selectRelease } from './ci/release-tag.mjs';

/** One command in the release; throws when it exits non-zero. */
export type Run = (cmd: string, args: string[]) => void;

export interface ReleaseOptions {
  git: Git;
  run: Run;
  stagingUrl?: string;
  skipStagingCheck?: boolean;
  skipWorkers?: boolean;
  fetchImpl?: typeof fetch;
  stagingHeaders?: Record<string, string>;
  target?: string;
  create?: boolean;
  apply?: boolean;
  /** --tag: run release-tag.mjs here after the push. tagRelease throws when it fails or gh is not logged in. */
  tag?: boolean;
  tagRelease?: (o: { before: string; after: string; repo: string }) => void;
  announceKey?: string;
  announceGroupId?: number;
  announceSiteUrl?: string;
  announceReleases?: (opts: {
    releases: readonly Release[];
    commit: string;
    groupId?: number;
    siteUrl?: string;
    key: string;
    fetchImpl?: typeof fetch;
    log?: (line: string) => void;
  }) => Promise<AnnounceCloudResult>;
  cwd?: string;
  log?: (line: string) => void;
}

export const PRECHECKS: [string, string[]][] = [
  ['pnpm', ['exec', 'tsx', 'scripts/validate-release-announcement.ts']],
  ['pnpm', ['typecheck']],
];

/**
 * Production Workers deployed after the push, in binding order (#837, #1008): qqbot-reports binds qqbot-group-agent.
 * The top level of these configs is staging, so --env production is required.
 */
export const WORKERS: [string, [string, string[]]][] = [
  ['qqbot-group-agent', ['npx', ['wrangler', 'deploy', '--env', 'production', '--config', 'group-agent/wrangler.jsonc']]],
  ['qqbot-scheduler', ['npx', ['wrangler', 'deploy', '--env', 'production', '--config', 'scheduler/wrangler.jsonc']]],
  ['qqbot-reports', ['npx', ['wrangler', 'deploy', '--env', 'production', '--config', 'reports/wrangler.jsonc']]],
];
/** Printed, never run: every connector deploy drops the relay's WebSocket. */
export const CONNECTOR_DEPLOY: [string, string[]] = ['npx', ['wrangler', 'deploy', '--config', 'connector/wrangler.jsonc']];
export const RELAY_RESTART: [string, string[]] = ['pm2', ['restart', 'qqbot-connector']];
/** Printed, never run: production D1 changes stay an explicit step. */
export const D1_APPLY: [string, string[]] = ['npx', ['wrangler', 'd1', 'migrations', 'apply', 'qqbot-database', '--remote', '--config', 'gateway/wrangler.jsonc']];
export const GITHUB_REPO = process.env.GITHUB_REPOSITORY?.trim() || 'your-org/qqbot';

const short = (sha: string) => sha.slice(0, 12);
const command = ([cmd, args]: [string, string[]]) => `${cmd} ${args.join(' ')}`;
const announceCommand = (commit: string) => `pnpm exec tsx scripts/release-announce.ts --commit ${commit}`;

const INCOMPATIBLE: [string, RegExp][] = [
  ['DROP TABLE', /\bDROP\s+TABLE\b/i],
  ['DROP VIEW', /\bDROP\s+VIEW\b/i],
  // SQLite also accepts ALTER TABLE t DROP c, without COLUMN.
  ['DROP COLUMN', /\bALTER\s+TABLE\s[^;]*?\bDROP\b/i],
  ['RENAME', /\bRENAME\b/i],
];

/**
 * What in a migration breaks code that still runs on the old schema (#1008). Comments and quoted text are
 * ignored. DROP INDEX / TRIGGER are not listed: old code keeps working. A table rebuild (CREATE new, copy,
 * DROP, RENAME) is flagged too; whoever releases decides.
 */
export function classifyMigration(sql: string): string[] {
  const code = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
  return INCOMPATIBLE.filter(([, pattern]) => pattern.test(code)).map(([name]) => name);
}

interface ReleaseRange {
  from: string | null;
  to: string;
  connectorWorker: string[];
  relay: string[];
  migrations: { file: string; incompatible: string[] }[];
  notes: ReturnType<typeof selectRelease>;
  announcements: readonly Release[];
}

function readCommittedAnnouncements(git: Git, to: string): readonly Release[] {
  try {
    git('cat-file', '-e', `${to}:${RELEASE_MANIFEST}`);
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(git('show', `${to}:${RELEASE_MANIFEST}`));
  } catch {
    throw new Error(`目标提交 ${short(to)} 的 ${RELEASE_MANIFEST} 不是有效的 JSON`);
  }
  const releases = releasesFromManifest(parsed);
  if (!releases) {
    throw new Error(`目标提交 ${short(to)} 的 ${RELEASE_MANIFEST} 格式或内容无效`);
  }
  return releases;
}

/** What this release carries, from git alone (production..target): no remote D1 or GitHub calls. */
function inspectRange(git: Git, from: string | null, to: string): ReleaseRange {
  const announcements = readCommittedAnnouncements(git, to);
  if (!from) {
    return {
      from: null,
      to,
      connectorWorker: [],
      relay: [],
      migrations: [],
      notes: selectRelease([]),
      announcements,
    };
  }
  const names = (...args: string[]) => git('diff', '--no-renames', '--name-only', '-z', ...args, from, to).split('\0').filter(Boolean);
  const changed = names();
  const added = names('--diff-filter=A');
  return {
    from,
    to,
    connectorWorker: changed.filter(f => f.startsWith('connector/worker/') || f.startsWith('connector/lib/') || f === 'connector/wrangler.jsonc'),
    relay: changed.filter(f => f.startsWith('connector/host/') || f.startsWith('connector/lib/')),
    migrations: added.filter(f => /^gateway\/migrations\/[^/]+\.sql$/.test(f)).sort()
      .map(file => ({ file, incompatible: classifyMigration(git('show', `${to}:${file}`)) })),
    notes: selectRelease(added.filter(f => f.startsWith(RELEASE_NOTES_DIR))),
    announcements,
  };
}

const listed = (files: string[]) => files.length > 3 ? `${files.slice(0, 3).join('、')} 等 ${files.length} 个` : files.join('、');
const base = (file: string) => file.slice(file.lastIndexOf('/') + 1);
const tagCommand = (r: ReleaseRange) => `BEFORE=${r.from} AFTER=${r.to} GITHUB_REPOSITORY=${GITHUB_REPO} node scripts/ci/release-tag.mjs`;

/** Printed with the plan, before anything changes, so `pnpm release` without --yes already shows it. */
function planLines(r: ReleaseRange, skipWorkers?: boolean): string[] {
  const out = [
    skipWorkers
      ? 'production 推送之后跳过本地 Worker 部署（--skip-workers，交由 GitHub Actions 或手动执行）。'
      : `production 推送之后部署：${WORKERS.map(([name]) => name).join(' → ')}。connector 不自动部署。`,
  ];
  const compatible = r.migrations.filter(m => !m.incompatible.length), incompatible = r.migrations.filter(m => m.incompatible.length);
  if (compatible.length) out.push(`本次新增 D1 迁移（向后兼容）：${compatible.map(m => base(m.file)).join('、')}。要在 pnpm release --yes 之前应用到生产库：\n  ${command(D1_APPLY)}`);
  if (incompatible.length) out.push(`⚠ 不兼容的 D1 迁移：${incompatible.map(m => `${base(m.file)}（${m.incompatible.join('、')}）`).join('、')}。先发版，确认新代码在跑之后再应用；发版结束时会再打印命令。`);
  if (compatible.length && incompatible.length) out.push('⚠ 兼容和不兼容的迁移在同一次发版里：一次应用全部未应用的迁移会分不开先后。请按两阶段迁移顺序拆分（见 .agents/skills/vps-ops/SKILL.md）后再运行 --yes。');
  if (r.connectorWorker.length) out.push(`⚠ 本次改了 connector Worker（${listed(r.connectorWorker)}），发版后要手动部署，命令在最后。`);
  if (r.announcements.length) {
    out.push(`本次包含 ${r.announcements.length} 条启用的更新提醒（方案 A，由 release-announce.ts 按顺序发往 /api/internal/release-announcement）：${r.announcements.map(a => a.id).join('、')}`);
  }
  return out;
}

/** After the push: what is left for a person, and the optional tag run. Returns false when --tag did not succeed. */
function followUps(
  o: ReleaseOptions,
  r: ReleaseRange,
  state: { workersFailed: boolean; announceFailed: boolean; announcePending: boolean },
  log: (line: string) => void,
): boolean {
  if (state.workersFailed) {
    log(`production 已经是 ${short(r.to)}，云上群的 Worker 没有全部部署（见上面的命令）。另外还要人做：`);
  } else if (state.announceFailed) {
    log(`production 和云上群的 Worker 都是 ${short(r.to)}，但方案 A 更新提醒未全部发出。另外还要人做：`);
  } else {
    log(`发版完成：production${o.skipWorkers ? ' 已推送' : ' 和云上群的 Worker 都'}是 ${short(r.to)}。还要人做：`);
  }
  log('- 正式站几个页面能打开。');
  if (r.announcements.length > 0 && (state.workersFailed || state.announceFailed || state.announcePending)) {
    log(`- 发送或重试主群更新提醒（方案 A，D1 幂等去重）：\n  ${announceCommand(r.to)}`);
  } else if (r.announcements.length > 0) {
    log('- 群里的更新提醒只发了一次。');
  }
  const incompatible = r.migrations.filter(m => m.incompatible.length);
  if (incompatible.length) log(`- ⚠ 确认新代码在跑之后，应用不兼容的 D1 迁移（${incompatible.map(m => base(m.file)).join('、')}）：\n  ${command(D1_APPLY)}`);
  if (r.connectorWorker.length) {
    log(`- ⚠⚠ connector Worker 有改动（${listed(r.connectorWorker)}），没有自动部署。部署时转发程序会断开重连一次，挑群里安静的时候：\n  ${command(CONNECTOR_DEPLOY)}`);
  }
  if (r.relay.length) log(`- 转发程序的代码有改动（${listed(r.relay)}），发版不重启它：\n  ${command(RELAY_RESTART)}`);
  if (r.notes.kind === 'none') return true;
  if (r.notes.kind === 'error') {
    log(`- ✗ tag 和 Release：${r.notes.message}`);
    return !o.tag;
  }
  const manual = `在登录了 gh 的机器上、这个仓库目录里运行（tag 已存在就跳过）：\n  ${tagCommand(r)}`;
  if (!o.tag || !o.tagRelease || !r.from) {
    log(`- tag 和 Release ${r.notes.version}：等 GitHub Actions 的 Release tag 工作流。它没跑或失败时，${manual}`);
    return true;
  }
  log(`- tag 和 Release ${r.notes.version}：在本机运行 scripts/ci/release-tag.mjs`);
  try {
    o.tagRelease({ before: r.from, after: r.to, repo: GITHUB_REPO });
    return true;
  } catch (e: any) {
    log(`  ✗ 没有建成：${e?.message ?? e}。先看 Release 页面；还没有的话，${manual}`);
    return false;
  }
}

function currentCheckoutRef(git: Git): { ref: string; head: string } {
  const head = git('rev-parse', 'HEAD');
  try {
    const branch = git('symbolic-ref', '--short', '-q', 'HEAD');
    if (branch) return { ref: branch, head };
  } catch {}
  return { ref: head, head };
}

export async function release(
  o: ReleaseOptions,
): Promise<'checked' | 'released' | 'check-failed' | 'promote-failed' | 'workers-failed' | 'announce-failed' | 'tag-failed'> {
  const log = o.log ?? console.log;
  if (o.git('status', '--porcelain', '--untracked-files=no')) {
    throw new Error('工作区有已修改的已跟踪文件，先处理再发版');
  }
  o.git('fetch', '--quiet', '--prune', 'origin');
  const status = o.skipStagingCheck
    ? undefined
    : await fetchStagingStatus(o.stagingUrl ?? DEFAULT_STAGING_VERSION_URL, o.fetchImpl, o.stagingHeaders);
  const plan = planPromotion(o.git, status, {
    target: o.target,
    create: o.create,
    skipStagingCheck: o.skipStagingCheck,
  });

  if (status) {
    const details = [
      status.deployedAt ? `部署于 ${status.deployedAt}` : '',
      status.migrations ? `D1 迁移缺口 ${status.migrations.missing}` : '',
    ].filter(Boolean).join('，');
    log(`staging：${short(status.commit)}${details ? `（${details}）` : ''}`);
  } else {
    log('staging：已跳过 /api/version 核对（--skip-staging-check）');
  }
  log(`production：${plan.from ? short(plan.from) : '（新建）'} → ${short(plan.to)}  ${o.git('log', '-1', '--format=%s', plan.to)}`);
  const range = inspectRange(o.git, plan.from, plan.to);
  for (const line of planLines(range, o.skipWorkers)) log(line);
  if (!o.apply) {
    log('只检查，没有改动。确认无误后运行 pnpm release --yes。');
    return 'checked';
  }

  const prev = currentCheckoutRef(o.git);
  const switched = prev.head !== plan.to;
  if (switched) {
    log(`→ 切到目标提交 ${short(plan.to)}`);
    o.git('checkout', '--quiet', '--detach', plan.to);
  }

  for (const cmd of PRECHECKS) {
    const label = command(cmd);
    log(`→ ${label}`);
    try {
      o.run(...cmd);
    } catch (e: any) {
      log(`✗ 预检查失败在「${label}」：${e?.message ?? e}。未推送 production。`);
      if (switched) {
        try { o.git('checkout', '--quiet', prev.ref); } catch {}
      }
      return 'check-failed';
    }
  }

  try {
    log(`→ 推送 origin production → ${short(plan.to)}`);
    o.git('push', 'origin', `${plan.to}:refs/heads/production`);
    log('已推送 production（Workers Builds 与 GitHub Actions 将按该提交触发）。');
  } catch (e: any) {
    log(`✗ 推送 production 被拒绝：${e?.message ?? e}`);
    return 'promote-failed';
  }

  let workersFailed = false;
  if (o.skipWorkers) {
    log('→ 已跳过生产 Worker 部署（--skip-workers）');
  } else {
    for (const [i, [name, cmd]] of WORKERS.entries()) {
      log(`→ 部署 ${name}：${command(cmd)}`);
      try {
        o.run(...cmd);
      } catch (e: any) {
        log(`✗ ${name} 部署失败：${e?.message ?? e}`);
        log(`production 已经是 ${short(plan.to)}，没有回滚。这个目录现在检出的就是它；查清楚之后在这里按顺序运行：\n${WORKERS.slice(i).map(([, c]) => command(c)).join('\n')}`);
        workersFailed = true;
        break;
      }
    }
  }

  let announceFailed = false;
  let announcePending = false;
  if (range.announcements.length > 0) {
    const key = (o.announceKey ?? process.env.RELEASE_ANNOUNCE_KEY ?? '').trim();
    if (workersFailed) {
      announcePending = true;
    } else if (!key) {
      announcePending = true;
      log(`未设置 RELEASE_ANNOUNCE_KEY，请通过 GitHub Actions（release-deploy.yml）或设置密钥后手动运行：\n  ${announceCommand(plan.to)}`);
    } else {
      log(`→ 发送方案 A 更新提醒（共 ${range.announcements.length} 条）`);
      try {
        const announceImpl = o.announceReleases ?? (async (opts) => {
          const groupId = opts.groupId ?? resolveGroupId({ cwd: o.cwd });
          return announceCloudReleases({
            releases: opts.releases,
            commit: opts.commit,
            groupId,
            siteUrl: opts.siteUrl,
            key: opts.key,
            fetchImpl: opts.fetchImpl,
            log: opts.log,
          });
        });
        const res = await announceImpl({
          releases: range.announcements,
          commit: plan.to,
          groupId: o.announceGroupId,
          siteUrl: o.announceSiteUrl,
          key,
          fetchImpl: o.fetchImpl,
          log,
        });
        if (!res.ok) announceFailed = true;
      } catch (e: any) {
        log(`✗ 方案 A 更新提醒发送失败：${e?.message ?? e}`);
        announceFailed = true;
      }
    }
  }

  const tagged = followUps(o, range, { workersFailed, announceFailed, announcePending }, log);
  if (workersFailed) return 'workers-failed';
  if (announceFailed) return 'announce-failed';
  return tagged ? 'released' : 'tag-failed';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const args = process.argv.slice(2);
  const value = (flag: string) => {
    const i = args.indexOf(flag);
    if (i < 0) return undefined;
    const v = args[i + 1];
    if (!v || v.startsWith('--')) throw new Error(`${flag} 缺少参数值`);
    return v;
  };
  const cwd = process.cwd();
  const groupRaw = value('--group-id');
  const announceGroupId = groupRaw !== undefined ? Number(groupRaw) : undefined;
  if (groupRaw !== undefined && (!Number.isSafeInteger(announceGroupId) || announceGroupId! <= 0)) {
    console.error('拒绝发版：--group-id 必须是正整数');
    process.exitCode = 1;
  } else {
    release({
      cwd,
      git: gitIn(cwd),
      run: (cmd, argv) => execFileSync(cmd, argv, { cwd, stdio: 'inherit' }),
      stagingUrl: value('--staging-url') ?? process.env.QQBOT_STAGING_VERSION_URL,
      skipStagingCheck: args.includes('--skip-staging-check'),
      skipWorkers: args.includes('--skip-workers'),
      target: value('--commit'),
      create: args.includes('--create'),
      apply: args.includes('--yes'),
      tag: args.includes('--tag'),
      announceSiteUrl:
        value('--site-url') ||
        process.env.RELEASE_ANNOUNCE_SITE_URL?.trim() ||
        process.env.PUBLIC_SITE_URL?.trim() ||
        undefined,
      announceGroupId,
      tagRelease: ({ before, after, repo }) => {
        try { execFileSync('gh', ['auth', 'status'], { cwd, stdio: 'ignore' }); } catch { throw new Error('这台机器上的 gh 没有登录（gh auth status 失败）'); }
        execFileSync(process.execPath, ['scripts/ci/release-tag.mjs'], {
          cwd,
          stdio: 'inherit',
          env: { ...process.env, BEFORE: before, AFTER: after, GITHUB_REPOSITORY: repo },
        });
      },
    }).then(result => {
      if (result !== 'checked' && result !== 'released') process.exitCode = 1;
    }).catch((e: any) => {
      console.error(`拒绝发版：${e?.message ?? e}`);
      process.exitCode = 1;
    });
  }
}
