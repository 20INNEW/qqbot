// CI & local unified offline suite runner (#1721).
// Auto-discovers test files under test/, connector/host/test/, and native-strict/
// instead of reading test/ci-suites.json or scripts/ci/suite-seconds.json.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TS_NODE_ARGS } from '../ts-loader.mjs';

export const TEST_CALL = /(?:^|[^\w.$])test\s*\(/;
export const DEFAULT_TIMEOUT_MS = 300_000;

export const DOCUMENT_PRELOAD_FILES = [];

export const BRAIN_PRELOAD_FILES = [];

export const LIVE_OR_MANUAL_FILES = [
  'test/edge-routes-bench.ts',
  'test/reports-list-bench.ts',
];

export const KNOWN_FAILING = {};

const CODE_EXT = /\.(?:[cm]?[jt]s|tsx?|py)$/;

function walkFiles(dir, relPrefix, skipDirs, out = []) {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!skipDirs.has(rel)) walkFiles(abs, rel, skipDirs, out);
    } else if (entry.isFile() && CODE_EXT.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push({ abs, rel });
    }
  }
  return out;
}

/**
 * Discovers all offline Node & Python tests and partitions them into execution groups.
 */
export function discoverSuitePlan(root) {
  const liveSet = new Set(LIVE_OR_MANUAL_FILES);
  const knownSet = new Set(Object.keys(KNOWN_FAILING));
  const docSet = new Set(DOCUMENT_PRELOAD_FILES);
  const brainSet = new Set(BRAIN_PRELOAD_FILES);
  const hasBrainPreload = fs.existsSync(path.join(root, 'test/brain-offline-preload.mts'));

  const nodePool = [];
  const documentPreload = [];
  const brainPreload = [];
  const python = [];
  const knownFailing = [];
  const excluded = [];

  for (const { abs, rel } of walkFiles(path.join(root, 'test'), 'test', new Set(['test/fixtures', 'test/helpers']))) {
    if (liveSet.has(rel)) {
      excluded.push(rel);
      continue;
    }
    if (knownSet.has(rel)) {
      knownFailing.push({ file: rel, reason: KNOWN_FAILING[rel] });
      continue;
    }
    if (rel.endsWith('.py')) {
      python.push(rel);
      continue;
    }
    if (docSet.has(rel)) {
      documentPreload.push(rel);
      continue;
    }
    if (brainSet.has(rel)) {
      if (hasBrainPreload) brainPreload.push(rel);
      continue;
    }
    if (TEST_CALL.test(fs.readFileSync(abs, 'utf8'))) nodePool.push(rel);
  }

  for (const { abs, rel } of walkFiles(path.join(root, 'connector/host/test'), 'connector/host/test', new Set())) {
    if (rel.endsWith('.test.js') && TEST_CALL.test(fs.readFileSync(abs, 'utf8'))) nodePool.push(rel);
  }

  const nativeStrictTest = path.join(root, 'native-strict/test.mjs');
  if (fs.existsSync(nativeStrictTest) && TEST_CALL.test(fs.readFileSync(nativeStrictTest, 'utf8'))) {
    nodePool.push('native-strict/test.mjs');
  }

  const nativeStrictDir = path.join(root, 'native-strict');
  if (fs.existsSync(nativeStrictDir)) {
    for (const name of fs.readdirSync(nativeStrictDir).sort()) {
      if (/^test_.*\.py$/.test(name)) python.push(`native-strict/${name}`);
    }
  }

  nodePool.sort();
  python.sort();
  return { nodePool, documentPreload, brainPreload, python, knownFailing, excluded };
}

/**
 * Filters a discovered suite plan by substring or relative-path filters.
 */
export function filterPlan(plan, rawFilters) {
  const filters = rawFilters.map(f => f.replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean);
  if (!filters.length) return plan;
  const keep = file => filters.some(f => file === f || file.includes(f));
  return {
    ...plan,
    nodePool: plan.nodePool.filter(keep),
    documentPreload: plan.documentPreload.filter(keep),
    brainPreload: plan.brainPreload.filter(keep),
    python: plan.python.filter(keep),
    knownFailing: plan.knownFailing.filter(k => keep(k.file)),
  };
}

// Scratch dirs live under RUNNER_TEMP when the runner sets it (the runner wipes that per job);
// os.tmpdir() on macOS is under /var/folders, which nothing cleans (#1470).
export function scratchBase(env = process.env) {
  const dir = env.RUNNER_TEMP;
  try { if (dir && fs.statSync(dir).isDirectory()) return dir; } catch {}
  return os.tmpdir();
}

// Isolated HOME, stats, and model dirs for offline suites (#1470); safe to call cleanup more than once.
export function createScratch(base = scratchBase()) {
  const home = fs.mkdtempSync(path.join(base, 'ci-home-'));
  const statsDir = fs.mkdtempSync(path.join(base, 'ci-stats-'));
  const modelDir = fs.mkdtempSync(path.join(base, 'ci-model-'));
  const cleanup = () => {
    for (const d of [home, statsDir, modelDir]) fs.rmSync(d, { recursive: true, force: true });
  };
  return { home, statsDir, modelDir, cleanup };
}

function runCommand(cmd, args, env, cwd, timeoutMs, activeChildren) {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd, stdio: 'inherit', env });
    activeChildren.add(child);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    const finish = result => {
      clearTimeout(timer);
      activeChildren.delete(child);
      resolve(result);
    };
    child.on('error', error => finish({ error, status: null, signal: null, timedOut }));
    child.on('close', (status, signal) => finish({ status, signal, timedOut }));
  });
}

async function runPythonPool(files, concurrency, env, cwd, timeoutMs, activeChildren) {
  const results = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, files.length) }, async () => {
    while (cursor < files.length) {
      const file = files[cursor++];
      const started = Date.now();
      const r = await runCommand('python3', [file], env, cwd, timeoutMs, activeChildren);
      const outcome = r.timedOut || r.signal ? 'timeout' : r.status === 0 ? 'pass' : 'fail';
      results.push({ name: file, outcome, seconds: Math.max(0, Math.round((Date.now() - started) / 1000)) });
      console.log(`${outcome.toUpperCase()} ${file} (${results.at(-1).seconds}s)`);
    }
  });
  await Promise.all(workers);
  results.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return results;
}

function parseCliArgs(argv) {
  let discover = false;
  const filters = [];
  for (const arg of argv) {
    if (arg === '--discover') discover = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
    else filters.push(arg);
  }
  return { discover, filters };
}

async function main() {
  const root = path.resolve(import.meta.dirname, '../..');
  const { discover, filters } = parseCliArgs(process.argv.slice(2));
  const discovered = discoverSuitePlan(root);
  const plan = filterPlan(discovered, filters);
  const totalSelected = plan.nodePool.length
    + plan.documentPreload.length
    + plan.brainPreload.length
    + plan.python.length
    + (discover ? plan.knownFailing.length : 0);

  if (filters.length && totalSelected === 0) {
    console.error(`No offline suites matched filter(s): ${filters.join(', ')}`);
    process.exit(2);
  }

  const concurrency = Math.max(2, Math.min(8, os.availableParallelism()));
  const scratch = createScratch();
  const activeChildren = new Set();

  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      for (const child of activeChildren) try { child.kill('SIGKILL'); } catch {}
      scratch.cleanup();
      process.exit(128 + os.constants.signals[sig]);
    });
  }

  const childEnv = {
    ...process.env,
    CI: 'true',
    HOME: scratch.home,
    QQBOT_STATS_DIR: scratch.statsDir,
    QQBOT_MODEL_DIR: scratch.modelDir,
  };

  const results = [];
  try {
    const runGroup = async (name, cmd, args, note = '') => {
      const started = Date.now();
      console.log(`::group::${name} (${args.length} args)`);
      const r = await runCommand(cmd, args, childEnv, root, DEFAULT_TIMEOUT_MS, activeChildren);
      console.log('::endgroup::');
      const outcome = r.timedOut || r.signal ? 'timeout' : r.status === 0 ? 'pass' : 'fail';
      const seconds = Math.max(0, Math.round((Date.now() - started) / 1000));
      results.push({ name, outcome, seconds, note });
      console.log(`${outcome.toUpperCase()} ${name} (${seconds}s)`);
    };

    if (plan.nodePool.length) {
      await runGroup(
        `node-pool (${plan.nodePool.length} files, concurrency=${concurrency})`,
        process.execPath,
        [...TS_NODE_ARGS, '--experimental-test-module-mocks', '--test', '--test-reporter=spec', `--test-concurrency=${concurrency}`, ...plan.nodePool],
      );
    }

    if (plan.documentPreload.length) {
      await runGroup(
        `document-offline (${plan.documentPreload.length} files)`,
        process.execPath,
        [...TS_NODE_ARGS, '--experimental-test-module-mocks', '--import', './test/document-offline.mts', '--test', '--test-reporter=spec', '--test-concurrency=1', ...plan.documentPreload],
      );
    }

    if (plan.brainPreload.length) {
      for (const file of plan.brainPreload) {
        await runGroup(
          `brain-offline (${file})`,
          process.execPath,
          [...TS_NODE_ARGS, '--experimental-test-module-mocks', '--import', './test/brain-offline-preload.mts', file],
        );
      }
    }

    if (plan.python.length) {
      console.log(`::group::python (${plan.python.length} files, concurrency=${concurrency})`);
      const pyResults = await runPythonPool(plan.python, concurrency, childEnv, root, DEFAULT_TIMEOUT_MS, activeChildren);
      console.log('::endgroup::');
      results.push(...pyResults.map(r => ({ ...r, note: '' })));
    }

    if (discover && plan.knownFailing.length) {
      for (const { file, reason } of plan.knownFailing) {
        const isPy = file.endsWith('.py');
        const cmd = isPy ? 'python3' : process.execPath;
        const args = isPy ? [file] : [...TS_NODE_ARGS, '--experimental-test-module-mocks', '--test', '--test-reporter=spec', file];
        await runGroup(file, cmd, args, reason);
      }
    }
  } finally {
    scratch.cleanup();
  }

  const failed = results.filter(r => r.outcome !== 'pass');
  const rows = results.map(r => `| \`${r.name}\` | ${r.outcome === 'pass' ? '✅ pass' : r.outcome === 'timeout' ? '⏱️ timeout' : '❌ fail'} | ${r.seconds}s | ${r.note ?? ''} |`);
  const summaryLines = [
    `### Test suites (concurrency=${concurrency}${filters.length ? `, filter=${filters.join(' ')}` : ''}${discover ? ', discover: report only' : ''})`,
    '',
    `${results.length - failed.length}/${results.length} groups/suites passed (selected ${totalSelected} files)`,
    '',
    '| Group / File | Result | Time | Notes |',
    '|---|---|---|---|',
    ...rows,
  ];
  if (discover) {
    summaryLines.push(
      '',
      '#### Known failing (probed above, report only)',
      ...plan.knownFailing.map(k => `- \`${k.file}\`: ${k.reason}`),
      '',
      '#### Excluded (live / manual / browser)',
      ...plan.excluded.map(f => `- \`${f}\``),
    );
  }
  const summary = [...summaryLines, ''].join('\n');
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log(summary);
  process.exitCode = !discover && failed.length ? 1 : 0;
}

// realpath: macOS tmpdir is under the /var -> /private/var symlink, and import.meta.filename is resolved.
const realArgv1 = process.argv[1] && (() => { try { return fs.realpathSync(process.argv[1]); } catch { return path.resolve(process.argv[1]); } })();
if (realArgv1 && realArgv1 === fs.realpathSync(import.meta.filename)) await main();
