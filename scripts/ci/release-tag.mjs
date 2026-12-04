// Creates the git tag and GitHub Release for a push to production (#997).
// .agents/skills/release-ops/SKILL.md has the rules;
// .github/workflows/release-tag.yml runs this with BEFORE/AFTER from the push event.
//
// The version is the one release-notes/v<semver>.md file the push added
// (git diff --diff-filter=A <before> <after>). None: log one line and do nothing. More than one,
// or a badly named or unparsable file: fail. An existing tag is never moved or overwritten.
import { execFileSync } from 'node:child_process';
import path from 'node:path';

export const RELEASE_NOTES_DIR = 'release-notes/';
// v<major>.<minor>.<patch>, optionally -<pre-release> as in semver 2.0.0. No +build: tags and
// release URLs stay plain.
const IDENT = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const VERSION = `v(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-${IDENT}(?:\\.${IDENT})*)?`;
const NOTES_FILE = new RegExp(`^release-notes/(${VERSION})\\.md$`);
const ZERO_SHA = /^0{40}$/;
const SHA = /^[0-9a-f]{40}$/;

export const isReleaseNotesPath = file => typeof file === 'string' && file.startsWith(RELEASE_NOTES_DIR);

/** 'v0.2.4' for release-notes/v0.2.4.md; null for any other path. */
export function versionFromPath(file) {
  const m = typeof file === 'string' ? NOTES_FILE.exec(file) : null;
  return m ? m[1] : null;
}

function unquote(value) {
  if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) return value.slice(1, -1);
  return value;
}

/**
 * Splits optional front matter from the Release body. Front matter is the first line `---`,
 * then `name: …`, `prerelease: true|false` and/or `date: YYYY-MM-DD`, then `---`. Anything else
 * there is an error. `date` is only for the website's 更新公告 page (#1002); the Release ignores it.
 * Throws with a message naming the file.
 */
export function parseReleaseNotes(text, version, file = `${RELEASE_NOTES_DIR}${version}.md`) {
  const lines = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  let name = version;
  let prerelease = true;
  let date;
  let start = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
    if (end < 0) throw new Error(`${file}：front matter 以 --- 开头，但没有结束的 ---。`);
    const seen = new Set();
    for (const raw of lines.slice(1, end)) {
      const line = raw.trim();
      if (!line) continue;
      const m = /^([A-Za-z_]+)\s*:\s*(.*)$/.exec(line);
      if (!m) throw new Error(`${file}：front matter 这一行看不懂「${line}」，只能写 name: …、prerelease: true|false 和 date: YYYY-MM-DD。`);
      const [, key, rawValue] = m;
      if (seen.has(key)) throw new Error(`${file}：front matter 里 ${key} 写了两次。`);
      seen.add(key);
      const value = unquote(rawValue.trim());
      if (key === 'name') {
        if (!value) throw new Error(`${file}：name 是空的。不写 name 时标题就是 ${version}。`);
        name = value;
      } else if (key === 'prerelease') {
        if (value !== 'true' && value !== 'false') throw new Error(`${file}：prerelease 只能是 true 或 false，现在是「${rawValue.trim()}」。`);
        prerelease = value === 'true';
      } else if (key === 'date') {
        if (!isCalendarDate(value)) throw new Error(`${file}：date 要写成 YYYY-MM-DD 的真实日期（北京时间的发版日），现在是「${rawValue.trim()}」。`);
        date = value;
      } else {
        throw new Error(`${file}：front matter 不认识 ${key}，只能写 name、prerelease 和 date。`);
      }
    }
    start = end + 1;
  }
  const body = lines.slice(start).join('\n').trim();
  if (!body) throw new Error(`${file}：没有正文。文件内容就是 Release 正文，不能为空。`);
  return date === undefined ? { name, prerelease, body } : { name, prerelease, date, body };
}

/** True for a real day written YYYY-MM-DD, such as 2026-10-21; not 2026-02-30. */
export function isCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

/**
 * Picks the release from the files a push added. Only release-notes/ paths count.
 * { kind: 'none' } | { kind: 'one', file, version } | { kind: 'error', message }.
 */
export function selectRelease(added) {
  const notes = (added ?? []).filter(isReleaseNotesPath);
  const badNames = notes.filter(file => !versionFromPath(file));
  if (badNames.length) {
    return { kind: 'error', message: `release-notes/ 下新增的文件名必须是 v<semver>.md（例如 release-notes/v0.2.4.md），这些不是：${badNames.join('、')}。没有打 tag，也没有建 Release。` };
  }
  if (!notes.length) return { kind: 'none' };
  if (notes.length > 1) {
    return { kind: 'error', message: `这次推送新增了 ${notes.length} 个版本文件：${notes.join('、')}。一次发版只能有一个新版本文件，没有打 tag，也没有建 Release。多半是上一次发版之后又合入了一个发版公告 PR；按 .agents/skills/release-ops/SKILL.md 手动给每个版本建 Release。` };
  }
  return { kind: 'one', file: notes[0], version: versionFromPath(notes[0]) };
}

/**
 * The whole run with git and gh injected. git(args) and gh(args, input?) return stdout.
 * Returns { action: 'none' | 'skip' | 'created', … }; throws when the workflow must fail.
 */
export function runReleaseTag({ before, after, repo, git, gh, log = console.log }) {
  if (!SHA.test(after ?? '')) throw new Error(`推送后的提交不是 40 位 SHA：「${after ?? ''}」。`);
  if (!SHA.test(before ?? '') || ZERO_SHA.test(before)) {
    throw new Error(`推送前的提交是「${before ?? ''}」，没法比较这次推送新增了哪些文件（新建分支时就是这样）。没有打 tag，也没有建 Release；需要的话按 .agents/skills/release-ops/SKILL.md 手动建。`);
  }
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo ?? '')) throw new Error(`仓库名不对：「${repo ?? ''}」。`);
  const added = git(['diff', '--no-renames', '--name-only', '--diff-filter=A', '-z', before, after, '--', RELEASE_NOTES_DIR])
    .split('\0').filter(Boolean);
  const picked = selectRelease(added);
  if (picked.kind === 'error') throw new Error(picked.message);
  if (picked.kind === 'none') {
    log(`${before.slice(0, 7)}..${after.slice(0, 7)} 没有新增 release-notes/v<版本>.md，不打 tag，也不建 Release。`);
    return { action: 'none' };
  }
  const { file, version } = picked;
  const notes = parseReleaseNotes(git(['show', `${after}:${file}`]), version, file);
  const refs = JSON.parse(gh(['api', `repos/${repo}/git/matching-refs/tags/${version}`]) || '[]');
  if (refs.some(ref => ref?.ref === `refs/tags/${version}`)) {
    log(`tag ${version} 已经存在，跳过：不移动 tag，也不改已有的 Release（${file}）。`);
    return { action: 'skip', version };
  }
  const payload = { tag_name: version, target_commitish: after, name: notes.name, body: notes.body, prerelease: notes.prerelease, draft: false };
  const created = JSON.parse(gh(['api', '-X', 'POST', `repos/${repo}/releases`, '--input', '-'], JSON.stringify(payload)) || '{}');
  log(`已创建 ${notes.prerelease ? 'Pre-release' : 'Release'}「${notes.name}」，tag ${version} 在 ${after.slice(0, 7)}：${created.html_url ?? '(没有返回链接)'}`);
  return { action: 'created', version, url: created.html_url };
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const run = (cmd, args, input) => execFileSync(cmd, args, {
    encoding: 'utf8',
    input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
  });
  try {
    runReleaseTag({
      before: process.env.BEFORE,
      after: process.env.AFTER,
      repo: process.env.GITHUB_REPOSITORY,
      git: args => run('git', args),
      gh: (args, input) => run('gh', args, input),
    });
  } catch (error) {
    console.error(`::error::${error?.message ?? error}`);
    process.exit(1);
  }
}
