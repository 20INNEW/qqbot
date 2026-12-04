// Offline tests for the release-announcement pull-request guard (#488).
// Runs in the always-on hygiene job.
import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseAnnouncementViolation, releaseNotesProblems } from './release-announcement-guard.mjs';

const manifest = 'release-announcement.json';

test('a feature pull request that edits the manifest fails and states the rule', () => {
  const message = releaseAnnouncementViolation({
    event: 'pull_request',
    files: ['src/brain.ts', manifest],
    headRef: 'feat/481-something',
  });
  assert.match(message, /普通功能 PR 不改这个文件/);
  assert.match(message, /发布说明/);
  assert.match(message, /release\//);
  assert.match(message, /feat\/481-something/);
  assert.match(message, /推送到 main 和其他事件不检查/);
});

test('a release/ pull request that edits the manifest passes', () => {
  assert.equal(releaseAnnouncementViolation({
    event: 'pull_request',
    files: [manifest, 'CONTRIBUTING.md'],
    headRef: 'release/2026-10-13-notes',
  }), null);
});

test('only a branch that starts with release/ is a release announcement', () => {
  for (const headRef of ['release', 'Release/notes', 'chore/release/notes', 'releases/notes', 'refs/heads/release/notes', ' release/notes']) {
    const message = releaseAnnouncementViolation({ event: 'pull_request', files: [manifest], headRef });
    assert.ok(message, headRef);
    assert.match(message, /release\//);
  }
});

test('a pull request that does not edit the root manifest passes', () => {
  assert.equal(releaseAnnouncementViolation({
    event: 'pull_request',
    files: ['AGENTS.md', 'notes/release-announcement.json'],
    headRef: 'chore/488-release-announcement-final-commit',
  }), null);
});

test('an empty change list passes', () => {
  assert.equal(releaseAnnouncementViolation({ event: 'pull_request', files: [], headRef: 'feat/x' }), null);
});

test('push to main is not checked even when the manifest changed', () => {
  assert.equal(releaseAnnouncementViolation({
    event: 'push',
    files: [manifest],
    headRef: 'main',
  }), null);
});

for (const [event, label] of [['schedule', 'schedule'], ['workflow_dispatch', 'workflow_dispatch'], [undefined, '(missing)'], ['', '(empty)']]) {
  test(`${label} is not checked`, () => {
    assert.equal(releaseAnnouncementViolation({ event, files: [manifest], headRef: 'feat/x' }), null);
    assert.equal(releaseAnnouncementViolation({ event, files: null, headRef: 'feat/x' }), null);
  });
}

test('a pull request with an unknown file list fails closed', () => {
  for (const files of [null, undefined]) {
    const message = releaseAnnouncementViolation({ event: 'pull_request', files, headRef: 'release/notes' });
    assert.match(message, /release-announcement\.json/);
    assert.match(message, /fetch-depth: 2/);
  }
});

test('a missing head branch is not a release announcement', () => {
  for (const headRef of [undefined, '', null]) {
    const message = releaseAnnouncementViolation({ event: 'pull_request', files: [manifest], headRef });
    assert.match(message, /分支「\(空\)」/);
  }
});

// release-notes/ (#997, see .agents/skills/release-ops/SKILL.md).
const notesFile = 'release-notes/v0.2.4.md';
const goodNotes = { path: notesFile, text: '---\nname: v0.2.4 · 标题\n---\n正文\n' };
const notesProblems = args => releaseNotesProblems({ event: 'pull_request', headRef: 'release/v0.2.4', files: [], added: [], notes: [], ...args });

test('a release/ pull request with the manifest and one new version file passes', () => {
  assert.deepEqual(notesProblems({ files: [manifest, notesFile], added: [notesFile], notes: [goodNotes] }), []);
});

test('a release/ pull request may add a version file without touching the manifest', () => {
  assert.deepEqual(notesProblems({ files: [notesFile], added: [notesFile], notes: [goodNotes] }), []);
});

test('a release/ pull request that edits the manifest without a version file fails', () => {
  const problems = notesProblems({ files: [manifest] });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /改了 release-announcement\.json，但没有新增 release-notes\/v<版本>\.md/);
  assert.match(problems[0], /\.agents\/skills\/release-ops\/SKILL\.md/);
});

test('a second release/ pull request for the same version may edit the file already on main', () => {
  assert.deepEqual(notesProblems({ files: [manifest, notesFile], added: [], notes: [goodNotes] }), []);
  // Deleting a version file does not count as writing this release's notes.
  assert.equal(notesProblems({ files: [manifest, 'release-notes/v0.2.3.md'], added: [], notes: [] }).length, 1);
});

test('a release/ pull request that adds two version files fails', () => {
  const other = { path: 'release-notes/v0.2.5.md', text: '正文' };
  const problems = notesProblems({ files: [manifest, notesFile, other.path], added: [notesFile, other.path], notes: [goodNotes, other] });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /只能新增一个版本文件，本次新增了 2 个/);
});

test('a branch that does not start with release/ may not touch release-notes/', () => {
  for (const [files, added] of [[[notesFile], [notesFile]], [[notesFile], []], [['release-notes/v0.2.3.md'], []]]) {
    const problems = notesProblems({ headRef: 'feat/997-x', files, added, notes: [goodNotes] });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /只有分支名以 release\/ 开头的发版公告 PR 能改这个目录，本次分支「feat\/997-x」/);
  }
  assert.match(notesProblems({ headRef: undefined, files: [notesFile], added: [notesFile] })[0], /分支「\(空\)」/);
  assert.deepEqual(notesProblems({ headRef: 'feat/997-x', files: ['src/brain.ts'], added: [] }), []);
});

test('every event checks the names and front matter of tracked version files', () => {
  for (const event of ['pull_request', 'push', 'schedule', undefined]) {
    const problems = releaseNotesProblems({ event, headRef: 'feat/x', files: [], added: [], notes: [
      goodNotes,
      { path: 'release-notes/0.2.5.md', text: '正文' },
      { path: 'release-notes/notes/v0.2.6.md', text: '正文' },
      { path: 'release-notes/v0.2.7.md', text: '---\nprerelease: maybe\n---\n正文' },
    ] });
    assert.equal(problems.length, 3, String(event));
    assert.match(problems[0], /^release-notes\/0\.2\.5\.md：release-notes\/ 下只放 v<semver>\.md/);
    assert.match(problems[1], /^release-notes\/notes\/v0\.2\.6\.md：/);
    assert.match(problems[2], /^release-notes\/v0\.2\.7\.md：prerelease 只能是 true 或 false/);
  }
});

test('pushes and other events do not check branches or counts', () => {
  for (const event of ['push', 'workflow_dispatch', 'schedule']) {
    assert.deepEqual(releaseNotesProblems({ event, headRef: 'main', files: null, added: null, notes: [goodNotes] }), []);
  }
});

test('a pull request with unknown changed or added files fails closed', () => {
  for (const [files, added] of [[null, []], [[], null], [undefined, undefined]]) {
    const problems = notesProblems({ files, added });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /fetch-depth: 2/);
  }
});
