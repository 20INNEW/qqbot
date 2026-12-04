// Renders local/CI `<worker>/wrangler.jsonc` from tracked `<worker>/wrangler.example.jsonc` (#1752).
// Pure Node built-ins only so Cloudflare Workers Builds can run it before `pnpm install`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WRANGLER_TARGETS = Object.freeze([
  'gateway',
  'group-agent',
  'connector',
  'scheduler',
  'reports',
  'monitor',
  'content-webhook',
]);
export const PROD_D1_PLACEHOLDER = '<your-prod-d1-database-id>';
export const STAGING_D1_PLACEHOLDER = '<your-staging-d1-database-id>';
export const NIL_UUID = '00000000-0000-0000-0000-000000000000';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIX_RE = /^[a-z][a-z0-9-]{0,30}$/;
const TARGET_ENVS = new Set(['all', 'production', 'staging']);

function validateUuid(name, value) {
  if (!UUID_RE.test(value)) {
    throw new Error(`Invalid ${name}: expected a Cloudflare D1 UUID, got "${value}"`);
  }
  return value;
}

/**
 * Resolves `<target>/wrangler.jsonc` when present on disk, otherwise falls back to `<target>/wrangler.example.jsonc`.
 * Accepts either a target directory name (`gateway`) or a relative config path (`gateway/wrangler.jsonc`).
 */
export function resolveWranglerConfigPath(targetOrPath, rootDir = ROOT) {
  const normalized = String(targetOrPath).replaceAll('\\', '/').replace(/\/+$/, '');
  const dir = normalized.endsWith('/wrangler.jsonc') || normalized.endsWith('/wrangler.example.jsonc')
    ? path.posix.dirname(normalized)
    : normalized;
  const localPath = path.join(rootDir, dir, 'wrangler.jsonc');
  if (fs.existsSync(localPath)) return localPath;
  return path.join(rootDir, dir, 'wrangler.example.jsonc');
}

/** Renders a `wrangler.example.jsonc` template string using environment variables. */
export function renderWranglerText(template, { env = process.env, targetEnv = 'all' } = {}) {
  if (!TARGET_ENVS.has(targetEnv)) {
    throw new Error(`Invalid targetEnv "${targetEnv}": expected all, production, or staging`);
  }

  const rawProd = typeof env.CF_D1_DATABASE_ID === 'string' ? env.CF_D1_DATABASE_ID.trim() : '';
  const rawStaging = typeof env.CF_D1_STAGING_DATABASE_ID === 'string' ? env.CF_D1_STAGING_DATABASE_ID.trim() : '';
  const prefix = typeof env.CF_WORKER_PREFIX === 'string' ? env.CF_WORKER_PREFIX.trim() : '';

  const prodId = rawProd ? validateUuid('CF_D1_DATABASE_ID', rawProd) : '';
  const stagingId = rawStaging ? validateUuid('CF_D1_STAGING_DATABASE_ID', rawStaging) : '';
  if (prefix && !PREFIX_RE.test(prefix)) {
    throw new Error(`Invalid CF_WORKER_PREFIX: expected lowercase slug matching ${PREFIX_RE}, got "${prefix}"`);
  }

  let output = template;

  if (output.includes(PROD_D1_PLACEHOLDER)) {
    if (prodId) output = output.replaceAll(PROD_D1_PLACEHOLDER, prodId);
    else if (targetEnv === 'staging') output = output.replaceAll(PROD_D1_PLACEHOLDER, NIL_UUID);
    else throw new Error(`Missing CF_D1_DATABASE_ID (required to render ${PROD_D1_PLACEHOLDER})`);
  }

  if (output.includes(STAGING_D1_PLACEHOLDER)) {
    if (stagingId) output = output.replaceAll(STAGING_D1_PLACEHOLDER, stagingId);
    else if (targetEnv === 'production') output = output.replaceAll(STAGING_D1_PLACEHOLDER, NIL_UUID);
    else throw new Error(`Missing CF_D1_STAGING_DATABASE_ID (required to render ${STAGING_D1_PLACEHOLDER})`);
  }

  if (prefix && prefix !== 'qqbot') {
    output = output.replaceAll('"qqbot-', `"${prefix}-`);
  }

  return output;
}

/** Renders `<target>/wrangler.example.jsonc` into `<target>/wrangler.jsonc`. */
export function renderWranglerFile(
  target,
  { rootDir = ROOT, env = process.env, targetEnv = 'all', ifMissing = false, force = false, dryRun = false } = {},
) {
  if (!WRANGLER_TARGETS.includes(target)) {
    throw new Error(`Unknown wrangler target "${target}". Expected one of: ${WRANGLER_TARGETS.join(', ')}`);
  }

  const examplePath = path.join(rootDir, target, 'wrangler.example.jsonc');
  const outPath = path.join(rootDir, target, 'wrangler.jsonc');
  const existed = fs.existsSync(outPath);

  if (existed && ifMissing) {
    return { target, path: outPath, action: 'existing' };
  }
  if (existed && !force) {
    throw new Error(`Refusing to overwrite existing ${target}/wrangler.jsonc without --force (or pass --if-missing)`);
  }
  if (!fs.existsSync(examplePath)) {
    throw new Error(`Missing template file: ${target}/wrangler.example.jsonc`);
  }

  const template = fs.readFileSync(examplePath, 'utf8');
  const rendered = renderWranglerText(template, { env, targetEnv });
  if (!dryRun) {
    fs.writeFileSync(outPath, rendered, 'utf8');
  }

  return {
    target,
    path: outPath,
    action: dryRun ? 'dry-run' : (existed ? 'overwritten' : 'rendered'),
  };
}

function parseCliArgs(argv) {
  const targets = [];
  let targetEnv = 'all';
  let ifMissing = false;
  let force = false;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--env') {
      if (i + 1 >= argv.length) throw new Error('--env requires a value (all|production|staging)');
      targetEnv = argv[++i];
    } else if (arg.startsWith('--env=')) {
      targetEnv = arg.slice('--env='.length);
    } else if (arg === '--if-missing') {
      ifMissing = true;
    } else if (arg === '--force') {
      force = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      targets.push(arg);
    }
  }

  return { targets: targets.length ? targets : [...WRANGLER_TARGETS], targetEnv, ifMissing, force, dryRun };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    for (const target of opts.targets) {
      const result = renderWranglerFile(target, opts);
      console.log(`${result.action}: ${result.target}/wrangler.jsonc`);
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
