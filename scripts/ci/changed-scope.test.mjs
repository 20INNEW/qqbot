// Offline tests for the CI change-scope classifier (#200). Runs in the always-on hygiene job.
import test from 'node:test';
import assert from 'node:assert/strict';
import { backendChecksNeeded, changedFiles } from './changed-scope.mjs';

const cases = [
  ['UI-only pull request skips', 'pull_request', ['dashboard-ui/src/App.tsx', 'dashboard-ui/test/x.test.ts'], false],
  ['UI lockfile only skips', 'pull_request', ['dashboard-ui/pnpm-lock.yaml'], false],
  ['mixed UI and bot change runs', 'pull_request', ['dashboard-ui/src/App.tsx', 'src/brain.ts'], true],
  ['gateway change runs', 'pull_request', ['gateway/api/proxy.js'], true],
  ['root file runs', 'pull_request', ['dashboard-ui/src/App.tsx', 'package.json'], true],
  ['workflow change runs', 'pull_request', ['.github/workflows/ci.yml'], true],
  ['rename out of the UI runs (both sides listed)', 'pull_request', ['dashboard-ui/src/a.ts', 'test/a.ts'], true],
  ['look-alike prefix runs', 'pull_request', ['dashboard-ui-old/x.ts', 'dashboard-ui'], true],
  ['harness skill markdown only skips (#737)', 'pull_request', ['.agents/skills/vps-ops/SKILL.md', 'AGENTS.md'], false],
  ['root markdown only skips', 'pull_request', ['CONTRIBUTING.md', 'AGENTS.md'], false],
  ['harness docs and UI together skip', 'pull_request', ['.agents/skills/repo-harness/SKILL.md', 'dashboard-ui/src/App.tsx'], false],
  ['harness docs plus code runs', 'pull_request', ['.agents/skills/repo-harness/SKILL.md', 'src/brain.ts'], true],
  ['markdown read by tests runs', 'pull_request', ['corpus/about-usage.md'], true],
  ['published jiajia skill runs', 'pull_request', ['skills/jiajia/SKILL.md'], true],
  ['subdirectory README runs', 'pull_request', ['scheduler/README.md'], true],
  ['non-markdown under .agents/skills runs', 'pull_request', ['.agents/skills/demo/script.sh'], true],
  ['release announcement JSON runs', 'pull_request', ['release-announcement.json'], true],
  ['empty change list runs', 'pull_request', [], true],
  ['unknown change list runs', 'pull_request', null, true],
  ['push to main runs', 'push', ['dashboard-ui/src/App.tsx'], true],
  ['schedule runs', 'schedule', ['dashboard-ui/src/App.tsx'], true],
  ['manual dispatch runs', 'workflow_dispatch', ['dashboard-ui/src/App.tsx'], true],
  ['missing event runs', undefined, ['dashboard-ui/src/App.tsx'], true],
];
for (const [name, event, files, needed] of cases) {
  test(name, () => {
    const result = backendChecksNeeded({ event, files });
    assert.equal(result.needed, needed);
    assert.ok(result.reason);
  });
}

const fakeGit = (parents, diff) => args => {
  if (args[0] === 'rev-list') return parents;
  if (args[0] === 'diff') { assert.deepEqual(args, ['diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD']); return diff; }
  throw new Error(`unexpected git ${args.join(' ')}`);
};

test('merge commit diff against its base parent, NUL separated', () => {
  assert.deepEqual(changedFiles(fakeGit('m b h\n', 'dashboard-ui/a b.ts\0dashboard-ui/中文.ts\0')), ['dashboard-ui/a b.ts', 'dashboard-ui/中文.ts']);
});
test('non-merge checkout is unknown', () => {
  assert.equal(changedFiles(fakeGit('c p\n', 'dashboard-ui/a.ts\0')), null);
});
test('git failure is unknown', () => {
  assert.equal(changedFiles(() => { throw new Error('fatal: bad revision'); }), null);
});
test('addedOnly asks git for added paths only (#997)', () => {
  const git = args => {
    if (args[0] === 'rev-list') return 'm b h\n';
    assert.deepEqual(args, ['diff', '--no-renames', '--name-only', '--diff-filter=A', '-z', 'HEAD^1', 'HEAD']);
    return 'release-notes/v0.2.4.md\0';
  };
  assert.deepEqual(changedFiles(git, { addedOnly: true }), ['release-notes/v0.2.4.md']);
  assert.equal(changedFiles(fakeGit('c p\n', ''), { addedOnly: true }), null);
});
