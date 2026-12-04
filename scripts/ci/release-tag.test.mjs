// Offline tests for the production-push tag and Release step (#997). No network: git and gh are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReleaseNotes, runReleaseTag, selectRelease, versionFromPath } from './release-tag.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BEFORE = 'a'.repeat(40);
const AFTER = 'b'.repeat(40);
const REPO = 'owner/repo';
const NOTES = '---\nname: v0.2.4 · 测试标题\n---\n\n2026-10-21 · 测试版。\n\n**问夹夹**\n\n- 一条。\n';

function fakes({ added = [], files = {}, tags = [], created = { html_url: 'https://example.invalid/r/v0.2.4' } } = {}) {
  const calls = { git: [], gh: [] };
  const git = args => {
    calls.git.push(args);
    if (args[0] === 'diff') {
      assert.deepEqual(args, ['diff', '--no-renames', '--name-only', '--diff-filter=A', '-z', BEFORE, AFTER, '--', 'release-notes/']);
      return added.map(file => `${file}\0`).join('');
    }
    if (args[0] === 'show') {
      const [rev, file] = args[1].split(/:(.*)/s);
      assert.equal(rev, AFTER, 'notes are read from the pushed commit');
      if (!(file in files)) throw new Error(`no ${file}`);
      return files[file];
    }
    throw new Error(`unexpected git ${args.join(' ')}`);
  };
  const gh = (args, input) => {
    calls.gh.push({ args, input });
    if (args[0] === 'api' && args[1].startsWith(`repos/${REPO}/git/matching-refs/tags/`)) {
      return JSON.stringify(tags.map(tag => ({ ref: `refs/tags/${tag}` })));
    }
    if (args.join(' ') === `api -X POST repos/${REPO}/releases --input -`) return JSON.stringify(created);
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  return { git, gh, calls };
}

const run = (f, extra = {}) => {
  const logs = [];
  const result = runReleaseTag({ before: BEFORE, after: AFTER, repo: REPO, git: f.git, gh: f.gh, log: line => logs.push(line), ...extra });
  return { result, logs };
};

test('the one added version file becomes a tag on the pushed commit and a Release', () => {
  const f = fakes({ added: ['release-notes/v0.2.4.md'], files: { 'release-notes/v0.2.4.md': NOTES } });
  const { result, logs } = run(f);
  assert.equal(result.action, 'created');
  assert.equal(result.version, 'v0.2.4');
  const post = f.calls.gh.find(call => call.args.includes('POST'));
  assert.deepEqual(JSON.parse(post.input), {
    tag_name: 'v0.2.4',
    target_commitish: AFTER,
    name: 'v0.2.4 · 测试标题',
    body: '2026-10-21 · 测试版。\n\n**问夹夹**\n\n- 一条。',
    prerelease: true,
    draft: false,
  });
  assert.match(logs.join('\n'), /已创建 Pre-release「v0\.2\.4 · 测试标题」，tag v0\.2\.4 在 bbbbbbb/);
});

test('no added version file does nothing and logs one line', () => {
  for (const added of [[], ['src/brain.ts']]) {
    const f = fakes({ added });
    const { result, logs } = run(f);
    assert.equal(result.action, 'none');
    assert.equal(logs.length, 1);
    assert.match(logs[0], /没有新增 release-notes\/v<版本>\.md，不打 tag，也不建 Release/);
    assert.equal(f.calls.gh.length, 0);
  }
});

test('more than one added version file fails without touching tags', () => {
  const f = fakes({ added: ['release-notes/v0.2.4.md', 'release-notes/v0.2.5.md'] });
  assert.throws(() => run(f), /新增了 2 个版本文件：release-notes\/v0\.2\.4\.md、release-notes\/v0\.2\.5\.md。一次发版只能有一个新版本文件/);
  assert.equal(f.calls.gh.length, 0);
});

test('a badly named added file fails', () => {
  const f = fakes({ added: ['release-notes/0.2.4.md'] });
  assert.throws(() => run(f), /必须是 v<semver>\.md.*release-notes\/0\.2\.4\.md/);
  assert.equal(f.calls.gh.length, 0);
});

test('an existing tag is skipped: no Release is created and the tag is not moved', () => {
  const f = fakes({ added: ['release-notes/v0.2.4.md'], files: { 'release-notes/v0.2.4.md': NOTES }, tags: ['v0.2.4'] });
  const { result, logs } = run(f);
  assert.equal(result.action, 'skip');
  assert.match(logs.join('\n'), /tag v0\.2\.4 已经存在，跳过/);
  assert.equal(f.calls.gh.filter(call => call.args.includes('POST')).length, 0);
});

test('a tag that only shares the prefix is not the same tag', () => {
  // matching-refs/tags/v0.2.4 also returns v0.2.40 and v0.2.4-rc.1.
  const f = fakes({ added: ['release-notes/v0.2.4.md'], files: { 'release-notes/v0.2.4.md': NOTES }, tags: ['v0.2.40', 'v0.2.4-rc.1'] });
  assert.equal(run(f).result.action, 'created');
});

test('bad front matter fails before anything is created', () => {
  const f = fakes({ added: ['release-notes/v0.2.4.md'], files: { 'release-notes/v0.2.4.md': '---\nprerelease: yes\n---\n正文\n' } });
  assert.throws(() => run(f), /prerelease 只能是 true 或 false/);
  assert.equal(f.calls.gh.length, 0);
});

test('a branch creation or a malformed push is refused with a reason', () => {
  const f = fakes();
  assert.throws(() => run(f, { before: '0'.repeat(40) }), /没法比较这次推送新增了哪些文件/);
  assert.throws(() => run(f, { before: undefined }), /没法比较/);
  assert.throws(() => run(f, { after: 'main' }), /不是 40 位 SHA/);
  assert.throws(() => run(f, { repo: '' }), /仓库名不对/);
  assert.equal(f.calls.git.length, 0);
});

test('front matter: defaults, name, prerelease, quotes and CRLF', () => {
  assert.deepEqual(parseReleaseNotes('正文\n', 'v1.0.0'), { name: 'v1.0.0', prerelease: true, body: '正文' });
  assert.deepEqual(parseReleaseNotes('---\nname: v0.2.1 · 答案固定链接: 第二段\n---\n正文', 'v0.2.1'),
    { name: 'v0.2.1 · 答案固定链接: 第二段', prerelease: true, body: '正文' });
  assert.deepEqual(parseReleaseNotes('﻿---\r\nprerelease: false\r\nname: "v1.0.0 正式版"\r\n---\r\n\r\n第一行\r\n第二行\r\n', 'v1.0.0'),
    { name: 'v1.0.0 正式版', prerelease: false, body: '第一行\n第二行' });
  assert.deepEqual(parseReleaseNotes("---\nname: 'v1'\n\n---\n正文", 'v1.0.0'), { name: 'v1', prerelease: true, body: '正文' });
  // A --- later in the body is a Markdown rule, not front matter.
  assert.equal(parseReleaseNotes('正文\n\n---\n\n后记', 'v1.0.0').body, '正文\n\n---\n\n后记');
});

test('front matter: date is an optional real YYYY-MM-DD day, and the Release ignores it (#1002)', () => {
  assert.deepEqual(parseReleaseNotes('---\nname: v0.2.4 · 更新公告\ndate: 2026-10-21\n---\n正文', 'v0.2.4'),
    { name: 'v0.2.4 · 更新公告', prerelease: true, date: '2026-10-21', body: '正文' });
  assert.equal(parseReleaseNotes('---\ndate: "2024-02-29"\n---\n正文', 'v0.2.4').date, '2024-02-29');
  assert.equal('date' in parseReleaseNotes('---\nname: x\n---\n正文', 'v0.2.4'), false);
  for (const bad of ['2026-02-30', '2026-10-1', '2026/10/21', '10月21日', '']) {
    assert.throws(() => parseReleaseNotes(`---\ndate: ${bad}\n---\n正文`, 'v0.2.4'), /date 要写成 YYYY-MM-DD/, bad);
  }
  assert.throws(() => parseReleaseNotes('---\ndate: 2026-10-21\ndate: 2026-10-22\n---\n正文', 'v0.2.4'), /date 写了两次/);
  const f = fakes({ added: ['release-notes/v0.2.4.md'], files: { 'release-notes/v0.2.4.md': '---\nname: v0.2.4\ndate: 2026-10-21\n---\n正文' } });
  run(f);
  const payload = JSON.parse(f.calls.gh.find(call => call.args.includes('POST')).input);
  assert.equal('date' in payload, false);
  assert.equal(payload.body, '正文');
});

test('front matter errors name the file and the problem', () => {
  const cases = [
    ['---\nname: x\n', /没有结束的 ---/],
    ['---\ntitle: x\n---\n正文', /不认识 title/],
    ['---\nname: x\nname: y\n---\n正文', /name 写了两次/],
    ['---\nname:\n---\n正文', /name 是空的/],
    ['---\nprerelease: True\n---\n正文', /prerelease 只能是 true 或 false/],
    ['---\n- name\n---\n正文', /看不懂/],
    ['---\nname: x\n---\n\n', /没有正文/],
    ['  \n', /没有正文/],
  ];
  for (const [text, pattern] of cases) {
    assert.throws(() => parseReleaseNotes(text, 'v0.2.4'), error => pattern.test(error.message) && error.message.startsWith('release-notes/v0.2.4.md'), text);
  }
});

test('version file names are v<semver>.md directly under release-notes/', () => {
  for (const [file, version] of [
    ['release-notes/v0.2.4.md', 'v0.2.4'],
    ['release-notes/v10.0.12.md', 'v10.0.12'],
    ['release-notes/v1.0.0-rc.1.md', 'v1.0.0-rc.1'],
  ]) assert.equal(versionFromPath(file), version, file);
  for (const file of ['release-notes/0.2.4.md', 'release-notes/v0.2.md', 'release-notes/v01.2.3.md', 'release-notes/v0.2.4.txt',
    'release-notes/v0.2.4+build.md', 'release-notes/old/v0.2.4.md', 'release-notes/README.md', 'notes/v0.2.4.md', 'release-notes/V0.2.4.md']) {
    assert.equal(versionFromPath(file), null, file);
  }
  assert.deepEqual(selectRelease(['notes/x.md', 'release-notes/v0.2.4.md']), { kind: 'one', file: 'release-notes/v0.2.4.md', version: 'v0.2.4' });
  assert.deepEqual(selectRelease([]), { kind: 'none' });
});

test('the workflow runs on GitHub-hosted ubuntu with only contents: write', () => {
  const text = readFileSync(path.join(root, '.github/workflows/release-tag.yml'), 'utf8').replace(/\r\n/g, '\n');
  const code = text.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n');
  assert.match(code, /^on:\n {2}push:\n {4}branches: \[production\]\n(?! )/m, 'only push to production');
  assert.doesNotMatch(code, /pull_request|workflow_dispatch|schedule/);
  assert.match(code, /^permissions:\n {2}contents: write\n(?! )/m, 'top-level permissions are exactly contents: write');
  assert.equal((code.match(/permissions:/g) ?? []).length, 1, 'no job widens permissions');
  const runsOn = [...code.matchAll(/runs-on:\s*(.+)/g)].map(m => m[1].trim());
  assert.deepEqual(runsOn, ['ubuntu-24.04']);
  assert.doesNotMatch(code, /CI_RUNS_ON|self-hosted/);
  assert.match(code, /persist-credentials: false/);
  assert.match(code, /run: node scripts\/ci\/release-tag\.mjs/);
  assert.doesNotMatch(code, /secrets\./, 'only the workflow token');
});
