/**
 * 转发程序的一次性配置（#328）：生成 <配置目录>/connector.json（0600），并把密钥写进对应的 Worker。
 * 在 Mac mini 上、要运行转发程序的那个用户的仓库检出目录里执行：
 *
 *   pnpm exec tsx scripts/connector-setup.ts --url wss://qqbot-connector-staging.<账号子域>.workers.dev/connect
 *
 * - 环境、端口、群号从这个检出目录的 config 里取：staging 用 3301/3302 和 config.groups，生产用 3201/3202。
 * - 已经有 connector.json 时拒绝执行（重新生成会换掉密钥），确实要换就加 --force。
 * - 地址只接受这个仓库的 connector Worker：`qqbot-connector(-staging).<账号子域>.workers.dev`。密钥和全部事件都会发到这个地址。
 * - 默认接着执行 `wrangler secret put CONNECTOR_KEY`，密钥经标准输入传过去，不出现在屏幕和命令历史里。
 *   写入失败时什么都不改：新配置不落盘，原来的 connector.json 保持不变，Worker 和本地的密钥不会对不上。
 *   加 --no-secret 跳过这一步，直接写配置。
 * 只打印 NapCat 要填的地址和 token，不打印 CONNECTOR_KEY。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRepoConfig } from '../src/db/wrangler-db.js';
import { writeFileAtomic } from '../src/atomic-file.js';

const isStaging = (cfg: any): boolean => cfg?.environment === 'staging';
const configDir = () => process.env.QQBOT_CONFIG_DIR || path.join(os.homedir(), '.config', 'qqbot');

export function connectorConfig(url: string, cfg: any, random = (n: number) => crypto.randomBytes(n).toString('base64url')) {
  let u: URL;
  try { u = new URL(url); } catch { throw new Error('--url 不是合法的地址'); }
  if (u.protocol !== 'wss:' || u.pathname !== '/connect' || u.search || u.hash || u.port || u.username) throw new Error('--url 要写成 wss://<Worker 地址>/connect');
  // Only this repository's connector Worker: the key and every QQ event go to this host.
  const host = /^qqbot-connector(-staging)?\.[a-z0-9-]+\.workers\.dev$/.exec(u.hostname);
  if (!host) throw new Error('--url 必须是 qqbot-connector 或 qqbot-connector-staging 的 workers.dev 地址');
  const staging = isStaging(cfg);
  if (staging !== !!host[1]) throw new Error(`这个检出目录是${staging ? ' staging' : '生产'}，但 --url 指向的是${staging ? '生产' : ' staging'}的 Worker`);
  const groups = (cfg.groups ?? []).map(Number).filter((g: number) => Number.isSafeInteger(g) && g > 0);
  if (staging && !groups.length) throw new Error('staging 的 config 里没有 groups');
  return {
    env: staging ? 'staging' : 'production',
    url: u.href,
    key: random(32),
    napcatToken: random(24),
    listenPort: staging ? 3301 : 3201,
    healthPort: staging ? 3302 : 3202,
    ...(staging ? { groups } : {}),
  };
}

/** Writes the Worker's secret; true when it worked. The CLI pipes the key into `wrangler secret put`. */
export type PutSecret = (key: string, env: 'production' | 'staging') => boolean;
const wranglerSecretPut: PutSecret = (key, env) => {
  const args = ['wrangler', 'secret', 'put', 'CONNECTOR_KEY', ...(env === 'staging' ? ['--env', 'staging'] : []), '--config', 'connector/wrangler.jsonc'];
  return spawnSync('npx', args, { input: key, stdio: ['pipe', 'inherit', 'inherit'], shell: process.platform === 'win32' }).status === 0;
};

/**
 * Writes `file` for `url`, after the Worker has the same key. On any failure nothing changes: the new config
 * never lands, and an existing connector.json stays as it was.
 */
export function setup({ file, url, cfg, force = false, putSecret = wranglerSecretPut as PutSecret | null }: { file: string; url: string; cfg: any; force?: boolean; putSecret?: PutSecret | null }) {
  if (fs.existsSync(file) && !force) throw new Error(`${file} 已经存在。重新生成会换掉密钥，确实要换就加 --force`);
  const c = connectorConfig(url, cfg);
  // The Worker gets the key first; only then does the config land (atomically). On failure nothing is written.
  if (putSecret && !putSecret(c.key, c.env as 'production' | 'staging'))
    throw new Error('写入 Worker 的密钥失败（检查 wrangler 的登录和权限）。什么都没有改，原来的 connector.json 保持不变');
  writeFileAtomic(file, JSON.stringify(c, null, 2) + '\n', 0o600);
  return c;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const args = process.argv.slice(2);
  const url = args[args.indexOf('--url') + 1];
  const file = path.join(configDir(), 'connector.json');
  try {
    if (!args.includes('--url') || !url) throw new Error('用法: pnpm exec tsx scripts/connector-setup.ts --url wss://<Worker 地址>/connect [--force] [--no-secret]');
    const c = setup({ file, url, cfg: loadRepoConfig(), force: args.includes('--force'), putSecret: args.includes('--no-secret') ? null : wranglerSecretPut });
    if (!args.includes('--no-secret')) console.log('CONNECTOR_KEY 已写入 Worker。');
    console.log(`已写入 ${file}（0600），环境：${c.env}`);
    console.log('\n在 NapCat 的网络配置里新增一个“WebSocket 客户端”（反向 WS）：');
    console.log(`  地址：ws://127.0.0.1:${c.listenPort}`);
    console.log(`  token：${c.napcatToken}`);
    console.log(`然后启动：pm2 start connector/host/main.js --name ${c.env === 'staging' ? 'qqbot-connector-staging' : 'qqbot-connector'} --interpreter "$(command -v node)"`);
  } catch (e: any) {
    console.error(`未完成：${e?.message ?? e}`);
    process.exitCode = 1;
  }
}
