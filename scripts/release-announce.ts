/**
 * 方案 A（#1741）：脱离源机 bot，直接读取已提交的 `release-announcement.json`，
 * 按文件顺序调用网站 Worker 的 `/api/internal/release-announcement` 发送主群更新提醒。
 * 幂等与防重由群 Worker 侧 D1 `release_ledger` 保证。
 *
 *   pnpm exec tsx scripts/release-announce.ts --dry-run
 *   pnpm exec tsx scripts/release-announce.ts --commit <40-hex> --site-url https://site.example
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RELEASE_MANIFEST, releasesFromManifest, type Release } from '../src/release-note.js';
import {
  RELEASE_ANNOUNCE_KEY_HEADER,
  RELEASE_ANNOUNCE_PATH,
  releaseAnswer,
  type ReleaseAnswerStatus,
} from '../src/release-announcement-protocol.js';

export const DEFAULT_SITE_URL = 'https://site.example';
export const DEFAULT_TIMEOUT_MS = 90_000;
const SHA40 = /^[0-9a-f]{40}$/i;

export type Git = (...args: string[]) => string;

export function gitIn(cwd: string): Git {
  return (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }).trim();
}

export function normalizeCommit(commit: string): string {
  const trimmed = commit.trim();
  if (!SHA40.test(trimmed)) {
    throw new Error(`--commit 必须是 40 位十六进制 SHA（实际：${trimmed || '(空)'}）`);
  }
  return trimmed.toLowerCase();
}

export function resolveEndpointUrl(siteUrl: string = DEFAULT_SITE_URL): string {
  let parsed: URL;
  try {
    parsed = new URL(siteUrl.trim());
  } catch {
    throw new Error(`站点地址无效：${siteUrl}`);
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
    throw new Error(`站点地址必须是无凭据的 http/https 地址：${siteUrl}`);
  }
  if ((parsed.pathname !== '/' && parsed.pathname !== '') || parsed.search || parsed.hash) {
    throw new Error(`站点地址必须是根域名（不含路径或查询参数）：${siteUrl}`);
  }
  return new URL(RELEASE_ANNOUNCE_PATH, parsed.href).href;
}

export function parseGroupId(raw: unknown, source = 'groupId'): number {
  if (typeof raw === 'number') {
    if (Number.isSafeInteger(raw) && raw > 0) return raw;
    throw new Error(`${source} 必须是正整数群号`);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^[1-9][0-9]{0,18}$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isSafeInteger(n) && n > 0) return n;
    }
  }
  throw new Error(`${source} 必须是正整数群号`);
}

export function resolveGroupId(opts: { groupId?: string | number; env?: NodeJS.ProcessEnv; cwd?: string } = {}): number {
  if (opts.groupId !== undefined && opts.groupId !== '') {
    return parseGroupId(opts.groupId, '--group-id');
  }
  const envGroup = (opts.env ?? process.env).RELEASE_ANNOUNCE_GROUP?.trim();
  if (envGroup) {
    return parseGroupId(envGroup, 'RELEASE_ANNOUNCE_GROUP');
  }
  const configPath = path.join(opts.cwd ?? process.cwd(), 'config.json');
  if (!fs.existsSync(configPath)) {
    throw new Error('找不到目标群号：请传入 --group-id、设置 RELEASE_ANNOUNCE_GROUP 或提供 config.json');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    throw new Error(`无法解析 ${configPath}`);
  }
  const first = raw && typeof raw === 'object' ? (raw as { groups?: unknown[] }).groups?.[0] : undefined;
  return parseGroupId(first, 'config.json groups[0]');
}

export function resolveAnnounceKey(opts: { keyFile?: string; env?: NodeJS.ProcessEnv } = {}): string {
  let key = '';
  if (opts.keyFile !== undefined) {
    try {
      key = fs.readFileSync(opts.keyFile, 'utf8').trim();
    } catch {
      throw new Error(`无法读取密钥文件：${opts.keyFile}`);
    }
  } else {
    key = (opts.env ?? process.env).RELEASE_ANNOUNCE_KEY?.trim() ?? '';
  }
  if (key.length < 32) {
    throw new Error('RELEASE_ANNOUNCE_KEY 未设置或长度不足 32 位（可用 --key-file 或环境变量提供）');
  }
  return key;
}

export function loadManifestReleases(opts: {
  git?: Git;
  commit?: string;
  cwd?: string;
  manifestPath?: string;
} = {}): { commit: string; exists: boolean; releases: readonly Release[] } {
  const git = opts.git ?? gitIn(opts.cwd ?? process.cwd());
  const commit = opts.commit !== undefined
    ? normalizeCommit(opts.commit)
    : normalizeCommit(git('rev-parse', '--verify', 'HEAD^{commit}'));

  let rawText: string;
  if (opts.manifestPath !== undefined) {
    if (!fs.existsSync(opts.manifestPath)) {
      return { commit, exists: false, releases: [] };
    }
    rawText = fs.readFileSync(opts.manifestPath, 'utf8');
  } else {
    try {
      git('cat-file', '-e', `${commit}:${RELEASE_MANIFEST}`);
    } catch {
      return { commit, exists: false, releases: [] };
    }
    rawText = git('show', `${commit}:${RELEASE_MANIFEST}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(`${RELEASE_MANIFEST} 不是有效的 JSON`);
  }
  const releases = releasesFromManifest(parsed);
  if (!releases) {
    throw new Error(`${RELEASE_MANIFEST} 格式或内容无效（请运行 validate-release-announcement.ts 检查）`);
  }
  return { commit, exists: true, releases };
}

export interface AnnounceItemResult {
  releaseId: string;
  status: ReleaseAnswerStatus | 'dry-run' | 'http-error' | 'network-error';
  reason?: string;
  httpStatus?: number;
}

export interface AnnounceCloudResult {
  ok: boolean;
  dryRun: boolean;
  commit: string;
  results: AnnounceItemResult[];
  stoppedAt?: string;
}

export interface AnnounceCloudOptions {
  releases: readonly Release[];
  commit: string;
  groupId: number;
  siteUrl?: string;
  key?: string;
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  log?: (line: string) => void;
}

/**
 * Send enabled release notes in file order to `/api/internal/release-announcement`.
 * Only `sent` advances to the next note; `failed`, `unknown`, `held`, `refused`, or any HTTP/network
 * error stops immediately so notes are never delivered out of order.
 */
export async function announceCloudReleases(opts: AnnounceCloudOptions): Promise<AnnounceCloudResult> {
  const log = opts.log ?? console.log;
  const commit = normalizeCommit(opts.commit);
  const groupId = parseGroupId(opts.groupId, 'groupId');
  const endpoint = resolveEndpointUrl(opts.siteUrl ?? DEFAULT_SITE_URL);

  if (opts.releases.length > 0) {
    const valid = releasesFromManifest(opts.releases.map(r => ({ id: r.id, text: r.text, enabled: true })));
    if (!valid || valid.length !== opts.releases.length) {
      throw new Error('更新提醒列表无效或存在重复 id');
    }
  }

  if (opts.releases.length === 0) {
    log('没有启用的更新提醒，跳过发送。');
    return { ok: true, dryRun: !!opts.dryRun, commit, results: [] };
  }

  if (opts.dryRun) {
    const results: AnnounceItemResult[] = [];
    for (const item of opts.releases) {
      log(`[dry-run] 准备发送更新提醒 ${item.id} → ${endpoint} (commit=${commit.slice(0, 12)})`);
      results.push({ releaseId: item.id, status: 'dry-run' });
    }
    return { ok: true, dryRun: true, commit, results };
  }

  const key = opts.key?.trim() ?? '';
  if (key.length < 32) {
    throw new Error('RELEASE_ANNOUNCE_KEY 未设置或长度不足 32 位');
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const results: AnnounceItemResult[] = [];

  for (const item of opts.releases) {
    const payload = { releaseId: item.id, text: item.text, commit, groupId };
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [RELEASE_ANNOUNCE_KEY_HEADER]: key,
        },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error: any) {
      const name = typeof error?.name === 'string' && error.name ? error.name : 'Error';
      log(`✗ ${item.id}：请求失败（${name}），按顺序停止，不继续发送后续提醒。`);
      results.push({ releaseId: item.id, status: 'network-error', reason: name });
      return { ok: false, dryRun: false, commit, results, stoppedAt: item.id };
    }

    if (response.status !== 200) {
      log(`✗ ${item.id}：HTTP ${response.status}，按顺序停止，不继续发送后续提醒。`);
      results.push({ releaseId: item.id, status: 'http-error', httpStatus: response.status });
      return { ok: false, dryRun: false, commit, results, stoppedAt: item.id };
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    const answer = releaseAnswer(body);
    if (!answer) {
      log(`✗ ${item.id}：响应格式无效，按顺序停止，不继续发送后续提醒。`);
      results.push({ releaseId: item.id, status: 'http-error', httpStatus: response.status, reason: 'invalid_response' });
      return { ok: false, dryRun: false, commit, results, stoppedAt: item.id };
    }

    const suffix = answer.reason ? ` (${answer.reason})` : '';
    results.push({ releaseId: item.id, status: answer.status, ...(answer.reason ? { reason: answer.reason } : {}) });
    if (answer.status === 'sent') {
      log(`✓ ${item.id}：sent${suffix}`);
      continue;
    }
    log(`✗ ${item.id}：${answer.status}${suffix}，按顺序停止，不继续发送后续提醒。`);
    return { ok: false, dryRun: false, commit, results, stoppedAt: item.id };
  }

  return { ok: true, dryRun: false, commit, results };
}

export async function runReleaseAnnounceCli(argv: string[], deps: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  git?: Git;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
} = {}): Promise<AnnounceCloudResult> {
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const log = deps.log ?? console.log;

  const flagValue = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    if (i < 0) return undefined;
    const val = argv[i + 1];
    if (!val || val.startsWith('--')) throw new Error(`${flag} 缺少参数值`);
    return val;
  };

  const dryRun = argv.includes('--dry-run');
  const siteUrl =
    flagValue('--site-url') ||
    env.RELEASE_ANNOUNCE_SITE_URL?.trim() ||
    env.PUBLIC_SITE_URL?.trim() ||
    DEFAULT_SITE_URL;
  const groupArg = flagValue('--group-id');
  const commitArg = flagValue('--commit');
  const keyFile = flagValue('--key-file');

  // Validate URL and explicit group early, even if the manifest has 0 enabled notes.
  resolveEndpointUrl(siteUrl);
  const { commit, exists, releases } = loadManifestReleases({ git: deps.git, commit: commitArg, cwd });
  if (!exists || releases.length === 0) {
    if (groupArg !== undefined) parseGroupId(groupArg, '--group-id');
    log(exists ? '没有启用的更新提醒，跳过发送。' : `${RELEASE_MANIFEST} 不存在于 ${commit.slice(0, 12)}，跳过发送。`);
    return { ok: true, dryRun, commit, results: [] };
  }

  const groupId = resolveGroupId({ groupId: groupArg, env, cwd });
  const key = dryRun ? undefined : resolveAnnounceKey({ keyFile, env });
  return announceCloudReleases({
    releases,
    commit,
    groupId,
    siteUrl,
    key,
    dryRun,
    fetchImpl: deps.fetchImpl,
    log,
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  runReleaseAnnounceCli(process.argv.slice(2)).then(result => {
    if (!result.ok) process.exitCode = 1;
  }).catch((error: any) => {
    console.error(`更新提醒发送失败：${error?.message ?? error}`);
    process.exitCode = 1;
  });
}
