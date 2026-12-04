import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gitIn } from '../../scripts/promote-production.js';
import {
  CONNECTOR_DEPLOY,
  D1_APPLY,
  GITHUB_REPO,
  PRECHECKS,
  RELAY_RESTART,
  WORKERS,
  classifyMigration,
  release,
  type ReleaseOptions,
} from '../../scripts/release.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

/**
 * Real git: a bare origin with main and production, a clone checked out at production (or main).
 * `files` are written in commit b, so they are the release range a..b.
 */
function setup(files: Record<string, string> = {}, opts: { checkout?: 'a' | 'b' } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'r-'));
  const origin = path.join(dir, 'origin.git'), work = path.join(dir, 'work');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, work], { stdio: 'ignore' });
  const git = gitIn(work);
  git('config', 'user.email', 'test@example.org');
  git('config', 'user.name', 'test');
  git('config', 'commit.gpgsign', 'false');
  git('checkout', '-q', '-b', 'main');
  fs.writeFileSync(path.join(work, 'f.txt'), 'a');
  git('add', 'f.txt');
  git('commit', '-q', '-m', 'a');
  const a = git('rev-parse', 'HEAD');
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    fs.writeFileSync(path.join(work, file), text);
    git('add', file);
  }
  git('commit', '-q', '--allow-empty', '-m', 'b');
  const b = git('rev-parse', 'HEAD');
  git('push', '-q', 'origin', 'main', `${a}:refs/heads/production`);
  if ((opts.checkout ?? 'a') === 'a') {
    git('checkout', '-q', '--detach', a);
  }
  const remote = (ref: string) => execFileSync('git', ['rev-parse', ref], { cwd: origin, encoding: 'utf8' }).trim();
  return { git, work, a, b, remote };
}

function stagingFetch(body: unknown | (() => unknown), status = 200): { fetchImpl: typeof fetch; hits: () => number } {
  let count = 0;
  const fetchImpl: typeof fetch = async () => {
    count++;
    const payload = typeof body === 'function' ? (body as () => unknown)() : body;
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, hits: () => count };
}

function options(
  r: ReturnType<typeof setup>,
  over: Partial<ReleaseOptions> & { stagingMigrationsMissing?: number; stagingCommit?: string } = {},
) {
  const calls: string[] = [];
  const lines: string[] = [];
  const { stagingMigrationsMissing = 0, stagingCommit = r.b, ...rest } = over;
  const sf = stagingFetch({
    commit: stagingCommit,
    deployedAt: '2026-11-19T00:00:00.000Z',
    migrations: { expected: 40, missing: stagingMigrationsMissing },
  });
  const o: ReleaseOptions = {
    cwd: r.work,
    git: r.git,
    apply: true,
    fetchImpl: sf.fetchImpl,
    stagingHeaders: {},
    run: (cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`);
    },
    log: line => lines.push(line),
    ...rest,
  };
  return { o, calls, lines, stagingHits: sf.hits };
}

const line = ([cmd, args]: [string, string[]]) => `${cmd} ${args.join(' ')}`;
const precheckCalls = PRECHECKS.map(line);
const workerCalls = WORKERS.map(([, cmd]) => line(cmd));

test('without --yes only prints the plan and changes nothing', async () => {
  const r = setup();
  const { o, calls, lines } = options(r, { apply: false });
  assert.equal(await release(o), 'checked');
  assert.deepEqual(calls, []);
  assert.equal(r.git('rev-parse', 'HEAD'), r.a);
  assert.equal(r.remote('refs/heads/production'), r.a);
  assert.match(lines.join('\n'), /pnpm release --yes/);
});

test('refuses when staging /api/version has missing D1 migrations or commit mismatch', async () => {
  const lagging = setup();
  const lagOpts = options(lagging, { stagingMigrationsMissing: 2 });
  await assert.rejects(release(lagOpts.o), /D1 迁移落后 2 个/);
  assert.deepEqual(lagOpts.calls, []);
  assert.equal(lagging.remote('refs/heads/production'), lagging.a);

  const mismatched = setup();
  const misOpts = options(mismatched, { stagingCommit: mismatched.a, target: mismatched.b });
  await assert.rejects(release(misOpts.o), /staging 当前运行的是/);
  assert.deepEqual(misOpts.calls, []);
});

test('--skip-staging-check skips querying /api/version and promotes target', async () => {
  const r = setup();
  const { o, calls, stagingHits } = options(r, { skipStagingCheck: true, target: r.b });
  assert.equal(await release(o), 'released');
  assert.equal(stagingHits(), 0);
  assert.deepEqual(calls, [...precheckCalls, ...workerCalls]);
  assert.equal(r.remote('refs/heads/production'), r.b);
});

test('prechecks run before pushing production; failure aborts push and restores checkout', async () => {
  const r = setup();
  const { o, calls, lines } = options(r);
  o.run = (cmd, args) => {
    const call = `${cmd} ${args.join(' ')}`;
    calls.push(call);
    if (call === 'pnpm typecheck') throw new Error('typecheck failed');
  };
  assert.equal(await release(o), 'check-failed');
  assert.deepEqual(calls, precheckCalls);
  assert.equal(r.remote('refs/heads/production'), r.a, 'production must not be pushed');
  assert.equal(r.git('rev-parse', 'HEAD'), r.a, 'checkout restored on precheck failure');
  assert.match(lines.join('\n'), /预检查失败在「pnpm typecheck」/);
});

test('pushes production, then deploys cloud Workers in binding order from target checkout', async () => {
  const r = setup();
  const { o, calls, lines } = options(r);
  const seen: string[] = [];
  o.run = (cmd, args) => {
    const call = `${cmd} ${args.join(' ')}`;
    calls.push(call);
    if (workerCalls.includes(call)) {
      seen.push(`${r.remote('refs/heads/production').slice(0, 7)} ${r.git('rev-parse', 'HEAD').slice(0, 7)}`);
    }
  };
  assert.equal(await release(o), 'released');
  assert.deepEqual(calls, [...precheckCalls, ...workerCalls]);
  assert.deepEqual(WORKERS.map(([name]) => name), ['qqbot-group-agent', 'qqbot-scheduler', 'qqbot-reports']);
  assert.ok(workerCalls.every(call => call.includes('--env production')));
  assert.ok(!workerCalls.some(call => call.includes('connector/')));
  assert.deepEqual(seen, WORKERS.map(() => `${r.b.slice(0, 7)} ${r.b.slice(0, 7)}`));
  const out = lines.join('\n');
  assert.match(out, /发版完成/);
  assert.doesNotMatch(out, /connector\/wrangler\.jsonc|pm2 restart|migrations apply|release-tag\.mjs|release-announce\.ts/);
});

test('--skip-workers pushes production without running wrangler deploy', async () => {
  const r = setup();
  const { o, calls, lines } = options(r, { skipWorkers: true });
  assert.equal(await release(o), 'released');
  assert.deepEqual(calls, precheckCalls);
  assert.equal(r.remote('refs/heads/production'), r.b);
  assert.match(lines.join('\n'), /已跳过生产 Worker 部署（--skip-workers）/);
});

test('a failed Worker deploy stops there without rollback and prints remaining commands', async () => {
  const r = setup();
  const { o, calls, lines } = options(r);
  const failing = workerCalls[1];
  o.run = (cmd, args) => {
    const call = `${cmd} ${args.join(' ')}`;
    calls.push(call);
    if (call === failing) throw new Error('Authentication error [code: 10000]');
  };
  assert.equal(await release(o), 'workers-failed');
  assert.deepEqual(calls, [...precheckCalls, workerCalls[0], workerCalls[1]]);
  assert.equal(r.remote('refs/heads/production'), r.b);
  const out = lines.join('\n');
  assert.match(out, /qqbot-scheduler[^\n]*Authentication error/);
  assert.ok(out.includes(`${workerCalls[1]}\n${workerCalls[2]}`), out);
  assert.doesNotMatch(out, /发版完成/);
});

test('Option A announcement: runs announceReleases when RELEASE_ANNOUNCE_KEY is set, prints command when unset', async () => {
  const manifest = JSON.stringify([
    { id: 'r1', enabled: true, text: '新增一条纯云端更新提醒。' },
    { id: 'r2', enabled: false, text: '关闭的提醒不会发送。' },
  ]);
  const withKey = setup({ 'release-announcement.json': manifest });
  const announced: unknown[] = [];
  const okRun = options(withKey, {
    announceKey: 'k'.repeat(32),
    announceGroupId: 20002,
    announceReleases: async opts => {
      announced.push(opts);
      return { ok: true, dryRun: false, commit: opts.commit, results: [{ releaseId: 'r1', status: 'sent' }] };
    },
  });
  assert.equal(await release(okRun.o), 'released');
  assert.equal(announced.length, 1);
  assert.deepEqual((announced[0] as any).releases.map((x: any) => x.id), ['r1']);

  const withoutKey = setup({ 'release-announcement.json': manifest });
  const noKeyRun = options(withoutKey, { announceKey: '' });
  const prevEnv = process.env.RELEASE_ANNOUNCE_KEY;
  delete process.env.RELEASE_ANNOUNCE_KEY;
  try {
    assert.equal(await release(noKeyRun.o), 'released');
  } finally {
    if (prevEnv !== undefined) process.env.RELEASE_ANNOUNCE_KEY = prevEnv;
  }
  assert.ok(noKeyRun.lines.join('\n').includes(`pnpm exec tsx scripts/release-announce.ts --commit ${withoutKey.b}`));

  const failingAnnounce = setup({ 'release-announcement.json': manifest });
  const failRun = options(failingAnnounce, {
    announceKey: 'k'.repeat(32),
    announceReleases: async opts => ({
      ok: false,
      dryRun: false,
      commit: opts.commit,
      stoppedAt: 'r1',
      results: [{ releaseId: 'r1', status: 'failed', reason: 'not_connected' }],
    }),
  });
  assert.equal(await release(failRun.o), 'announce-failed');
  assert.equal(failingAnnounce.remote('refs/heads/production'), failingAnnounce.b);
  assert.ok(failRun.lines.join('\n').includes(`pnpm exec tsx scripts/release-announce.ts --commit ${failingAnnounce.b}`));
});

test('a connector change in the range is called out with the command; the relay too', async () => {
  const worker = setup({ 'connector/worker/index.js': 'export default {}' });
  const w = options(worker);
  assert.equal(await release(w.o), 'released');
  const out = w.lines.join('\n');
  assert.ok(out.includes(line(CONNECTOR_DEPLOY)), out);
  assert.match(out, /connector\/worker\/index\.js/);
  assert.ok(!out.includes(line(RELAY_RESTART)));
  assert.ok(!w.calls.includes(line(CONNECTOR_DEPLOY)));

  const host = setup({ 'connector/host/upstream.js': 'x', 'connector/README.md': 'x' });
  const relay = options(host);
  assert.equal(await release(relay.o), 'released');
  assert.ok(!relay.lines.join('\n').includes(line(CONNECTOR_DEPLOY)));
  assert.ok(relay.lines.join('\n').includes(line(RELAY_RESTART)));
});

test('classifyMigration and migration range reminders work as expected', async () => {
  assert.deepEqual(classifyMigration('CREATE TABLE t (id TEXT PRIMARY KEY);'), []);
  assert.deepEqual(classifyMigration('DROP TABLE web_turns;'), ['DROP TABLE']);
  assert.deepEqual(classifyMigration('ALTER TABLE t DROP COLUMN c;'), ['DROP COLUMN']);
  assert.deepEqual(classifyMigration('ALTER TABLE t RENAME TO u;'), ['RENAME']);
  assert.deepEqual(classifyMigration('-- DROP TABLE x\nCREATE TABLE t (c TEXT);'), []);

  const compatible = setup({ 'gateway/migrations/0040_add_t.sql': 'CREATE TABLE t (id TEXT);' });
  const plan = options(compatible, { apply: false });
  assert.equal(await release(plan.o), 'checked');
  assert.ok(plan.lines.join('\n').includes(line(D1_APPLY)));

  const drop = setup({ 'gateway/migrations/0039_drop_old.sql': 'DROP TABLE web_turns;' });
  const dropDone = options(drop);
  assert.equal(await release(dropDone.o), 'released');
  const after = dropDone.lines.slice(dropDone.lines.findIndex(l => /发版完成/.test(l))).join('\n');
  assert.ok(after.includes(line(D1_APPLY)));
  assert.ok(!dropDone.calls.includes(line(D1_APPLY)));
});

test('new release-notes version prints command by default and runs release-tag only with --tag', async () => {
  const notes = { 'release-notes/v9.9.9.md': '---\nname: v9.9.9 · 测试\n---\n正文' };
  const printed = setup(notes);
  let asked = 0;
  const plain = options(printed, { tagRelease: () => { asked++; } });
  assert.equal(await release(plain.o), 'released');
  assert.equal(asked, 0);
  assert.ok(plain.lines.join('\n').includes(`BEFORE=${printed.a} AFTER=${printed.b} GITHUB_REPOSITORY=${GITHUB_REPO} node scripts/ci/release-tag.mjs`));

  const tagged = setup(notes);
  const runs: unknown[] = [];
  const withTag = options(tagged, { tag: true, tagRelease: args => { runs.push(args); } });
  assert.equal(await release(withTag.o), 'released');
  assert.deepEqual(runs, [{ before: tagged.a, after: tagged.b, repo: GITHUB_REPO }]);
});

test('refuses dirty working tree before touching anything', async () => {
  const dirty = setup();
  fs.writeFileSync(path.join(dirty.work, 'f.txt'), 'changed');
  await assert.rejects(release(options(dirty).o), /已修改的已跟踪文件/);
});
