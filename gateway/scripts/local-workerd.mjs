// #1186: runs a Worker entry on wrangler's local workerd with a local D1 built from the real migrations. Shared by
// check-mcp-workerd.mjs (CI) and mcp-local.mjs (manual), so the wrangler version and the config live in one place.
// Synthetic config only, no account, no remote resources.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runCaptured } from './run-captured.mjs';

export const WRANGLER = 'wrangler@4.147.0';
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
export const root = path.join(here, '..');
const tempBase = () => process.env.RUNNER_TEMP || os.tmpdir();
const D1_DB_NAME = 'local-d1';
const D1_DB_ID = '00000000-0000-0000-0000-000000000000';

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

function cleanEnv() {
  const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' };
  for (const key of Object.keys(env)) if (key.startsWith('CLOUDFLARE_') || key === 'CF_API_TOKEN' || key === 'CF_API_KEY') delete env[key];
  return env;
}

export function findSqliteFiles(dir) {
  const out = [];
  const d1Dir = path.join(dir, 'v3', 'd1');
  const walk = (cur) => {
    if (!fs.existsSync(cur)) return;
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.sqlite') && entry.name !== 'metadata.sqlite') out.push(full);
    }
  };
  walk(fs.existsSync(d1Dir) ? d1Dir : dir);
  return out.sort();
}

async function migrationsHash() {
  const migrationsDir = path.join(root, 'migrations');
  const names = (await fs.promises.readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).sort();
  const h = crypto.createHash('sha256').update(WRANGLER).update('\0');
  for (const name of names) {
    h.update(name).update('\0').update(await fs.promises.readFile(path.join(migrationsDir, name)));
  }
  return h.digest('hex').slice(0, 16);
}

/**
 * Applies all gateway/migrations once per unique migration set and caches the clean checkpointed
 * Wrangler state directory under RUNNER_TEMP (or os.tmpdir()) so workerd checks and check-d1-migrations
 * copy the migrated SQLite state in milliseconds instead of re-applying 80+ SQL files each time.
 */
let pendingTemplate;
export async function prepareLocalD1State() {
  const hash = await migrationsHash();
  const base = tempBase();
  fs.mkdirSync(base, { recursive: true });
  const cacheDir = path.join(base, `qqbot-local-d1-${hash}`);
  const readyFile = path.join(cacheDir, '.ready');
  if (fs.existsSync(readyFile) && findSqliteFiles(cacheDir).length === 1) return cacheDir;
  if (pendingTemplate) return pendingTemplate;

  pendingTemplate = (async () => {
    if (fs.existsSync(readyFile) && findSqliteFiles(cacheDir).length === 1) return cacheDir;
    const buildDir = fs.mkdtempSync(path.join(base, 'qqbot-local-d1-build-'));
    try {
      const buildEntry = path.join(buildDir, 'entry.js');
      const buildConfig = path.join(buildDir, 'wrangler.json');
      const buildState = path.join(buildDir, 'state');
      fs.writeFileSync(buildEntry, 'export default { fetch() { return new Response("ok"); } };\n');
      fs.writeFileSync(buildConfig, JSON.stringify({
        name: 'local-d1-template',
        main: buildEntry,
        compatibility_date: '2026-10-01',
        d1_databases: [{ binding: 'DB', database_name: D1_DB_NAME, database_id: D1_DB_ID, migrations_dir: path.join(root, 'migrations') }],
      }));
      runCaptured('npx', ['-y', WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--config', buildConfig, '--local', '--persist-to', buildState],
        { cwd: root, env: cleanEnv(), shell: process.platform === 'win32' });
      const files = findSqliteFiles(buildState);
      if (files.length !== 1) throw new Error(`expected 1 local D1 sqlite file, got ${files.length}`);
      const db = new DatabaseSync(files[0]);
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } finally { db.close(); }
      fs.writeFileSync(path.join(buildState, '.ready'), `${hash}\n`);
      try {
        fs.renameSync(buildState, cacheDir);
      } catch (err) {
        if (!fs.existsSync(readyFile) || findSqliteFiles(cacheDir).length !== 1) throw err;
      }
      return cacheDir;
    } finally {
      fs.rmSync(buildDir, { recursive: true, force: true });
    }
  })();

  try {
    return await pendingTemplate;
  } finally {
    pendingTemplate = undefined;
  }
}

/**
 * The temp wrangler config for one local workerd. `rules` come from wrangler.example.jsonc: the skill markdown is a
 * text module, and a temp config that drops the rules fails the bundle. wrangler dev then keeps the port open
 * and never answers, so a ready probe with no deadline hangs until the job is cancelled (#1619).
 */
export function localWorkerWranglerConfig({ name, entry, vars, minuteLimit, services = [], d1 = true, gateway, root: gatewayRoot }) {
  return {
    name, main: entry,
    compatibility_date: gateway.compatibility_date, compatibility_flags: gateway.compatibility_flags,
    // Workers Builds installs only gateway/ (#677): resolve the same aliases against gateway, not this temp dir.
    alias: Object.fromEntries(Object.entries(gateway.alias).map(([alias, target]) => [alias, path.resolve(gatewayRoot, target)])),
    rules: gateway.rules,
    vars,
    ...(services.length ? { services } : {}),
    ...(d1 === false ? {} : {
      d1_databases: [{ binding: 'DB', database_name: D1_DB_NAME, database_id: D1_DB_ID, migrations_dir: path.join(gatewayRoot, 'migrations') }],
    }),
    // The same rate limit binding as production, so the quota path runs on the real runtime. No SEARCH_LIMIT:
    // search is not rate limited locally, which does not change D1 reads.
    ratelimits: [{ name: 'MCP_LIMIT', namespace_id: '1', simple: { limit: minuteLimit, period: 60 } }],
  };
}

/**
 * startLocalWorker({ name, entry, vars, minuteLimit, seed, d1, port, onStdout }) → { base, stop(), log() }
 *   stop(): stops wrangler and everything it started, then removes the temp dir; returns a promise.
 *   entry: source of the temp entry module. Local workerd rejects module exports that are not handlers, and
 *          index.js also exports constants for the Node tests, so each caller re-exports or wraps the default handler.
 *   seed:  SQL run after the migrations.
 *   d1:    set false when the Worker under test does not need D1 (skips migrating/copying D1 state).
 *   companions: [{ name, entry }] other Workers started in the same wrangler dev, so `services` bindings reach them.
 *   services: [{ binding, service }] service bindings added to the Worker's config.
 *   ready: async (base) => boolean, replaces the default /mcp probe.
 * Throws after stop() when wrangler exits or workerd does not answer within about a minute.
 */
export async function startLocalWorker({ name, entry, vars, minuteLimit, seed, d1 = true, port, healthPath, onStdout, companions = [], services = [], ready: readyCheck }) {
  const gateway = JSON.parse(fs.readFileSync(new URL('../wrangler.example.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  const baseTemp = tempBase();
  fs.mkdirSync(baseTemp, { recursive: true });
  const dir = fs.mkdtempSync(path.join(baseTemp, `${name}-`));
  let child;
  // npx starts wrangler, which starts esbuild and workerd. SIGTERM to npx alone sometimes never ends it (CI hung here for
  // ten minutes after the check passed, #1305), so wrangler runs in its own process group and stop() signals the group:
  // SIGTERM, then SIGKILL if npx is still there after 10 seconds, and SIGKILL once more for anything left behind.
  const group = (signal) => {
    if (!child?.pid) return;
    try {
      if (process.platform === 'win32') child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch {} // ESRCH: already gone.
  };
  // A detached group outlives this process: if the caller dies without stop() (an uncaught error, process.exit), still
  // kill the group on the way out, so nothing is left on the self-hosted runner. A SIGKILL to this process skips this.
  const killOnExit = () => group('SIGKILL');
  process.once('exit', killOnExit);
  const stop = async () => {
    process.off('exit', killOnExit);
    if (child) {
      const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once('exit', resolve));
      group('SIGTERM');
      const force = setTimeout(() => group('SIGKILL'), 10_000);
      await exited;
      clearTimeout(force);
      group('SIGKILL');
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    const config = path.join(dir, 'wrangler.json');
    fs.writeFileSync(path.join(dir, 'entry.js'), entry);
    fs.writeFileSync(config, JSON.stringify(localWorkerWranglerConfig({
      name, entry: path.join(dir, 'entry.js'), vars, minuteLimit, services, d1, gateway, root,
    })));

    const extra = companions.flatMap((c) => {
      const file = path.join(dir, `${c.name}.entry.js`);
      const conf = path.join(dir, `${c.name}.wrangler.json`);
      fs.writeFileSync(file, c.entry);
      fs.writeFileSync(conf, JSON.stringify({ name: c.name, main: file, compatibility_date: gateway.compatibility_date }));
      return ['--config', conf];
    });
    const env = cleanEnv();
    const state = path.join(dir, 'state');
    if (d1 !== false) {
      const templateDir = await prepareLocalD1State();
      fs.cpSync(templateDir, state, { recursive: true, filter: (src) => path.basename(src) !== '.ready' });
      if (typeof seed === 'string' && seed.trim()) {
        const sqliteFiles = findSqliteFiles(state);
        if (sqliteFiles.length === 1) {
          const db = new DatabaseSync(sqliteFiles[0]);
          try {
            db.exec(seed);
            db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          } finally { db.close(); }
        } else {
          fs.writeFileSync(path.join(dir, 'seed.sql'), seed);
          runCaptured('npx', ['-y', WRANGLER, 'd1', 'execute', 'DB', '--file', path.join(dir, 'seed.sql'), '--config', config, '--local', '--persist-to', state],
            { cwd: root, env, shell: process.platform === 'win32' });
        }
      }
    }

    const listen = port || await freePort();
    child = spawn('npx', ['-y', WRANGLER, 'dev', '--config', config, ...extra, '--local', '--ip', '127.0.0.1', '--port', String(listen), '--persist-to', state],
      { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32', detached: process.platform !== 'win32' });
    let log = '';
    child.stdout.on('data', (b) => { log = (log + b).slice(-16000); onStdout?.(String(b)); });
    child.stderr.on('data', (b) => { log = (log + b).slice(-16000); });

    const base = `http://127.0.0.1:${listen}`;
    const deadline = Date.now() + 60_000;
    let ready = false;
    while (!ready && Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`wrangler exited:\n${log}`);
      // PUT, not GET: GET /mcp is the introduction page (#1188), which needs the ASSETS binding this temp config lacks.
      // A failed bundle still accepts the connection and never responds (#1619). Bound each probe so the minute
      // below is a real deadline, not a fetch that waits until the job is cancelled.
      const probe = readyCheck
        ? readyCheck(base)
        : fetch(`${base}${healthPath || '/mcp'}`, {
          method: healthPath ? 'GET' : 'PUT',
          ...(healthPath ? {} : { body: '{}' }),
          signal: AbortSignal.timeout(2_000),
        }).then((res) => healthPath ? res.status < 500 : res.status === 405);
      try { ready = await Promise.race([probe, new Promise((resolve) => setTimeout(() => resolve(false), 2_000))]); }
      catch { ready = false; }
      if (!ready) await new Promise((r) => setTimeout(r, 50));
    }
    if (!ready) throw new Error(`workerd did not start:\n${log}`);
    return { base, stop, log: () => log };
  } catch (error) {
    await stop();
    throw error;
  }
}
