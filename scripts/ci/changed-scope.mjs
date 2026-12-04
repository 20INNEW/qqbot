// Decides whether a CI run needs the root typecheck and suites jobs (#200, #653), and
// whether it needs the gateway job (#675). Only a pull request whose every changed path is
// under dashboard-ui/ or is documentation may skip the root jobs: root checks do not read the UI
// (enforced by check-hygiene.mjs), and the Dashboard UI workflow builds and tests it.
// Documentation is a .md file under .agents/skills/ or at the repository root (#737); only
// hygiene reads those, and hygiene always runs. Markdown elsewhere (corpus/, skills/jiajia/, …)
// is read by tests and counts as code. Gateway skips only when none of its own dependency paths changed
// (gateway-paths.mjs). Anything unknown, empty or failing runs everything.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gatewayChecksNeeded } from './gateway-paths.mjs';

const UI_ONLY = 'dashboard-ui/';
const isDoc = f => f.endsWith('.md') && (f.startsWith('.agents/skills/') || !f.includes('/'));
const skippable = f => f.startsWith(UI_ONLY) || isDoc(f);

export function backendChecksNeeded({ event, files }) {
  if (event !== 'pull_request') return { needed: true, reason: `event ${event ?? '(none)'} always runs everything` };
  if (!Array.isArray(files)) return { needed: true, reason: 'changed files unknown' };
  if (!files.length) return { needed: true, reason: 'no changed files found' };
  const outside = files.filter(f => !skippable(f));
  if (outside.length) return { needed: true, reason: `${outside.length} changed path(s) outside ${UI_ONLY} and docs, e.g. ${outside[0]}` };
  return { needed: false, reason: `all ${files.length} changed path(s) are under ${UI_ONLY} or documentation` };
}

const runGit = args => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// actions/checkout checks out the PR merge commit: parent 1 is the current base, so this diff
// is exactly what merging would change. Renames are listed as a deletion plus an addition.
// addedOnly: just the paths the merge adds (a rename's new path counts as added).
export function changedFiles(git = runGit, { addedOnly = false } = {}) {
  try {
    if (git(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(/\s+/).length !== 3) return null;
    const filter = addedOnly ? ['--diff-filter=A'] : [];
    return git(['diff', '--no-renames', '--name-only', ...filter, '-z', 'HEAD^1', 'HEAD']).split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const event = process.env.GITHUB_EVENT_NAME;
  const files = event === 'pull_request' ? changedFiles() : [];
  const backend = backendChecksNeeded({ event, files });
  const gateway = gatewayChecksNeeded({ event, files });
  console.log(`backend checks ${backend.needed ? 'needed' : 'skipped'}: ${backend.reason}`);
  console.log(`gateway checks ${gateway.needed ? 'needed' : 'skipped'}: ${gateway.reason}`);
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `backend=${backend.needed}\n`);
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `gateway=${gateway.needed}\n`);
  }
}
