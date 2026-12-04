// Ordinary pull requests must not edit the root release manifest (#488).
// A release-announcement PR is marked by a head branch starting with release/
// (see .agents/skills/release-ops/SKILL.md). A label is not
// a marker. Pushes, including the merge onto main, and every other event are
// not checked: that merge's ref is main, which does not start with release/.
import { isReleaseNotesPath, parseReleaseNotes, versionFromPath } from './release-tag.mjs';

export const RELEASE_MANIFEST = 'release-announcement.json';
export const RELEASE_BRANCH_PREFIX = 'release/';

/** Null when the edit is allowed or this event is not checked. Otherwise the rule to print. */
export function releaseAnnouncementViolation({ event, files, headRef } = {}) {
  if (event !== 'pull_request') return null;
  if (!Array.isArray(files)) {
    return 'pull_request 事件读不到改动文件列表，无法确认有没有改 release-announcement.json。hygiene 的检出需要带上 PR 合并提交的基线父提交（fetch-depth: 2）。';
  }
  if (!files.includes(RELEASE_MANIFEST)) return null;
  if (typeof headRef === 'string' && headRef.startsWith(RELEASE_BRANCH_PREFIX)) return null;
  const branch = typeof headRef === 'string' && headRef ? headRef : '(空)';
  return `release-announcement.json：普通功能 PR 不改这个文件。把建议的提醒文字写在 PR 描述的「发布说明」（长度、内容和禁止项见 AGENTS.md「Public release notes」）。发版提醒由维护者或发版负责人在推进 production 之前，用分支名以 release/ 开头的发版公告 PR 汇总写入该文件，作为发版前合入 main 的最后一个提交。本次是 pull_request，分支「${branch}」不以 release/ 开头。推送到 main 和其他事件不检查。`;
}

// release-notes/v<semver>.md is the GitHub Release body for one version (#997,
// see .agents/skills/release-ops/SKILL.md).
// Every event: each tracked file there is well named and parses (notes = [{ path, text }]).
// pull_request only (files = every changed path, added = the added ones): only release/ branches
// touch the folder; they add at most one version; and one that edits the manifest also adds a
// version file, or edits one already on main (a second announcement PR for a version not yet pushed).
export function releaseNotesProblems({ event, headRef, files, added, notes = [] } = {}) {
  const problems = [];
  for (const { path: file, text } of notes) {
    const version = versionFromPath(file);
    if (!version) {
      problems.push(`${file}：release-notes/ 下只放 v<semver>.md，例如 release-notes/v0.2.4.md，文件名就是要打的 tag。`);
      continue;
    }
    try { parseReleaseNotes(text, version, file); } catch (error) { problems.push(error.message); }
  }
  if (event !== 'pull_request') return problems;
  if (!Array.isArray(files) || !Array.isArray(added)) {
    problems.push('pull_request 事件读不到改动文件列表，无法确认 release-notes/ 有没有被改。hygiene 的检出需要带上 PR 合并提交的基线父提交（fetch-depth: 2）。');
    return problems;
  }
  const touched = files.filter(isReleaseNotesPath);
  if (!(typeof headRef === 'string' && headRef.startsWith(RELEASE_BRANCH_PREFIX))) {
    if (touched.length) {
      const branch = typeof headRef === 'string' && headRef ? headRef : '(空)';
      problems.push(`release-notes/：只有分支名以 release/ 开头的发版公告 PR 能改这个目录，本次分支「${branch}」改了 ${touched.join('、')}。Release 正文和 release-announcement.json 一起写在发版公告 PR 里（见 .agents/skills/release-ops/SKILL.md）。`);
    }
    return problems;
  }
  // Badly named files are already reported above.
  const newVersions = added.filter(versionFromPath);
  if (newVersions.length > 1) {
    problems.push(`release-notes/：一个发版公告 PR 只能新增一个版本文件，本次新增了 ${newVersions.length} 个：${newVersions.join('、')}。production 推送时多于一个会失败，不打 tag。`);
  }
  const present = new Set(notes.map(note => note.path));
  if (files.includes(RELEASE_MANIFEST) && !touched.some(file => present.has(file))) {
    problems.push('release-notes/：发版公告 PR 改了 release-announcement.json，但没有新增 release-notes/v<版本>.md。这个文件是 GitHub Release 的正文，推送 production 后据它打 tag、建 Release（见 .agents/skills/release-ops/SKILL.md）。如果这一版的文件已经由前一个发版公告 PR 合入 main、还没推 production，就在这个 PR 里把新提醒对应的内容补进那份文件。');
  }
  return problems;
}
