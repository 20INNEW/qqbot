// Bundles the gateway Worker the way Workers Builds does (#677).
// Installs only gateway/'s dependencies, then runs `wrangler deploy --dry-run`.
// Does not deploy, does not pass --remote, and strips Cloudflare credentials from the child env.
// Usage: node scripts/check-worker-bundle.mjs   (from gateway/)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const WRANGLER = 'wrangler@4.147.0';
const PNPM = 'pnpm@10.34.5';
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const gateway = path.join(here, '..');
const rootPkg = JSON.parse(fs.readFileSync(path.join(gateway, '..', 'package.json'), 'utf8'));
const gatewayPkg = JSON.parse(fs.readFileSync(path.join(gateway, 'package.json'), 'utf8'));

for (const name of ['@earendil-works/pi-ai', '@earendil-works/pi-agent-core']) {
  const want = rootPkg.dependencies?.[name];
  const got = gatewayPkg.dependencies?.[name];
  if (!want || got !== want) throw new Error(`${name}: gateway has ${got ?? 'nothing'}, root has ${want ?? 'nothing'}`);
}

// #1391: CopilotKit is pinned to exact versions. A range would let an install move it.
for (const name of ['@copilotkit/runtime', '@ag-ui/client', 'rxjs']) {
  const got = gatewayPkg.dependencies?.[name];
  if (!got || !/^\d+\.\d+\.\d+$/.test(got)) throw new Error(`${name} must be pinned to an exact version in gateway/package.json, got ${got ?? 'nothing'}`);
}

const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' };
for (const key of Object.keys(env)) {
  if (key.startsWith('CLOUDFLARE_') || key === 'CF_API_TOKEN' || key === 'CF_API_KEY') delete env[key];
}
const shell = process.platform === 'win32';
const run = (args) => execFileSync('npx', ['--yes', ...args], { cwd: gateway, stdio: 'inherit', env, shell });

run([PNPM, 'install', '--frozen-lockfile', '--ignore-scripts']);
run([WRANGLER, 'deploy', '--dry-run', '--config', 'wrangler.example.jsonc']);
