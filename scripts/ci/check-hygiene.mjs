// Repository hygiene checks that are cheap to enforce in code rather than in instructions.
// - No ASCII control characters (other than tab/newline/CR) in tracked text files: an escaped
//   "\b" written as a raw backspace once silently broke a regex in a real change.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { changedFiles } from './changed-scope.mjs';
import { registryProblems } from './d1-table-registry.mjs';
import {
  deadDocsReferenceProblems,
  docsSprawlProblems,
  harnessSizeProblems,
  subdirMarkdownProblems,
} from './light-harness.mjs';
import { schemaGovernanceProblems } from './schema-governance.mjs';
import {
  docScrapeProblems,
  orphanTestProblems,
  srcReadScrapeProblems,
  testScriptPolicyProblems,
} from './orphan-tests.mjs';
import { releaseAnnouncementViolation, releaseNotesProblems } from './release-announcement-guard.mjs';
import { ossPrivacyProblems } from './oss-privacy-check.mjs';
import {
  BRAIN_PRELOAD_FILES,
  DOCUMENT_PRELOAD_FILES,
  KNOWN_FAILING,
  LIVE_OR_MANUAL_FILES,
} from './run-suites.mjs';

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const existingTracked = files.filter(file => fs.existsSync(file));
const text = /\.(?:[cm]?[jt]sx?|jsonc?|md|ya?ml|py|sh|css|html|txt)$/i;
const problems = [];
const textSources = [];
for (const file of existingTracked) {
  if (!text.test(file)) continue;
  const content = fs.readFileSync(file, 'utf8');
  textSources.push({ path: file, text: content });
  const lines = content.split('\n');
  lines.forEach((line, i) => {
    const m = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.exec(line);
    if (m) problems.push(`${file}:${i + 1}: control character U+${m[0].charCodeAt(0).toString(16).padStart(4, '0')}`);
  });
}

// - Test & runner anti-bloat guardrails (#618, #1721):
//   1. Every JS/TS file under test/ (outside test/fixtures/, test/helpers/, and frozen helpers) calls node:test test().
//   2. package.json test:* scripts stay frozen to live/manual/external-repo entrypoints (offline suites auto-discover).
//   3. New tests under test/ or dashboard-ui/test/ do not scrape src/ source text via readFileSync.
//   4. Tests under test/, dashboard-ui/test/, gateway/test/, reports/test/, scheduler/test/ do not scrape .md docs via readFileSync.
//   5. Explicit runner lists in scripts/ci/run-suites.mjs point to existing tracked files.
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const trackedSet = new Set(files);
const testSources = existingTracked
  .filter(file => /^test\/.+\.(?:[cm]?[jt]sx?)$/.test(file))
  .map(file => ({ path: file, text: fs.readFileSync(file, 'utf8') }));
const scrapeSources = existingTracked
  .filter(file => /^(?:test|dashboard-ui\/test)\/.+\.(?:[cm]?[jt]sx?)$/.test(file))
  .map(file => ({ path: file, text: fs.readFileSync(file, 'utf8') }));
const docScrapeSources = existingTracked
  .filter(file => /^(?:test|dashboard-ui\/test|gateway\/test|reports\/test|scheduler\/test)\/.+\.(?:[cm]?[jt]sx?)$/.test(file))
  .map(file => ({ path: file, text: fs.readFileSync(file, 'utf8') }));
problems.push(...orphanTestProblems({ files: testSources, checkStaleAllowlist: true }));
problems.push(...testScriptPolicyProblems(pkg.scripts));
problems.push(...srcReadScrapeProblems({ files: scrapeSources, checkStaleAllowlist: true }));
problems.push(...docScrapeProblems({ files: docScrapeSources }));

for (const runnerFile of [
  ...LIVE_OR_MANUAL_FILES,
  ...Object.keys(KNOWN_FAILING),
  ...DOCUMENT_PRELOAD_FILES,
  ...BRAIN_PRELOAD_FILES,
]) {
  if (!trackedSet.has(runnerFile)) problems.push(`scripts/ci/run-suites.mjs: referenced file ${runnerFile} is not tracked`);
}

// - Root code and tests must not import dashboard-ui/: CI skips root typecheck, suites and gateway
//   for UI-only pull requests (#200, #653, scripts/ci/changed-scope.mjs).
const specifier = /\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;
for (const file of existingTracked) {
  if (!/^(?:src|test)\//.test(file) || !/\.(?:[cm]?[jt]sx?)$/.test(file)) continue;
  for (const [, spec] of fs.readFileSync(file, 'utf8').matchAll(specifier)) {
    if (spec.includes('dashboard-ui/')) problems.push(`${file}: imports ${spec}; root CI checks must not read dashboard-ui (move the test into dashboard-ui/test)`);
  }
}

// - Light Harness anti-rot guardrails:
//   1. No docs/ directory sprawl or subdirectory prose markdown docs.
//   2. UTF-8 byte ratchets on AGENTS.md, CONTRIBUTING.md, and .agents/skills/*/SKILL.md.
//   3. No dead local docs/*.md references in tracked text files (external URLs allowed).
problems.push(...docsSprawlProblems(existingTracked));
problems.push(...subdirMarkdownProblems(existingTracked));
const harnessFiles = new Map(textSources.map(entry => [entry.path, entry.text]));
if (fs.existsSync('.agents/skills')) {
  for (const dir of fs.readdirSync('.agents/skills', { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const skillPath = `.agents/skills/${dir.name}/SKILL.md`;
    if (fs.existsSync(skillPath) && !harnessFiles.has(skillPath)) {
      harnessFiles.set(skillPath, fs.readFileSync(skillPath, 'utf8'));
    }
  }
}
problems.push(...harnessSizeProblems({
  files: [...harnessFiles.entries()].map(([filePath, content]) => ({ path: filePath, text: content })),
}));
problems.push(...deadDocsReferenceProblems({ files: textSources }));

// - D1 one-way table-count ratchet (#993, #1773) and schema governance.
const migrationDir = 'gateway/migrations';
const migrations = fs.readdirSync(migrationDir)
  .filter(n => n.endsWith('.sql'))
  .sort()
  .map(name => ({ name, sql: fs.readFileSync(`${migrationDir}/${name}`, 'utf8') }));
problems.push(...registryProblems({ migrations }));
problems.push(...schemaGovernanceProblems({ migrations }));

// 普通 PR 不能改 release-announcement.json（规则见 .agents/skills/release-ops/SKILL.md）。
// pull_request 才检查；推送到 main 时分支名是 main，不能用同一条规则挡住发版公告合入。
const event = process.env.GITHUB_EVENT_NAME;
const changed = event === 'pull_request' ? changedFiles() : [];
const releaseProblem = releaseAnnouncementViolation({
  event,
  files: changed,
  headRef: process.env.GITHUB_HEAD_REF,
});
if (releaseProblem) problems.push(releaseProblem);

// release-notes/v<semver>.md 是 GitHub Release 正文，只在发版公告 PR 里改（规则见 .agents/skills/release-ops/SKILL.md）。
problems.push(...releaseNotesProblems({
  event,
  files: changed,
  added: event === 'pull_request' ? changedFiles(undefined, { addedOnly: true }) : [],
  headRef: process.env.GITHUB_HEAD_REF,
  notes: existingTracked
    .filter(file => file.startsWith('release-notes/'))
    .map(file => ({ path: file, text: fs.readFileSync(file, 'utf8') })),
}));

// - OSS privacy hygiene gate (#1751): no tracked real config files, .wrangler cache,
//   deploy/*.env secrets, personal home paths, ~/bin scripts, or hardcoded gateway ports.
problems.push(...ossPrivacyProblems({ files: existingTracked }));

if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`hygiene ok (${existingTracked.length} tracked files checked)`);
