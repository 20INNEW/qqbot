// Locks .github/workflows/dashboard.yml path triggers to the real external files
// imported or read by dashboard-ui/ (#1721), preventing broad 'gateway/**' triggers
// while catching any newly added cross-directory dependency.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseWorkflowYaml } from './workflow-yaml.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const IMPORT_RE = /\b(?:from|import)\s*\(?\s*['"](\.\.[^'"]+)['"]/g;
const REL_LITERAL_RE = /['"](\.\.\/[^'"]+)['"]/g;
const QUOTED_PATH_RE = /['"]([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*)['"]/g;

function matchesPathPattern(repoRelPath, pattern) {
  if (pattern === repoRelPath) return true;
  if (pattern.endsWith('/**')) {
    const prefix = pattern.slice(0, -2);
    return repoRelPath === prefix.slice(0, -1) || repoRelPath.startsWith(prefix);
  }
  return false;
}

export function discoverDashboardExternalDeps(root = ROOT) {
  const allTracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const trackedSet = new Set(allTracked);
  const trackedDirs = new Set(allTracked.map(file => path.posix.dirname(file)));
  const deps = new Set();
  for (const rel of allTracked) {
    if (!rel.startsWith('dashboard-ui/') || !CODE_FILE.test(rel)) continue;
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    const dir = path.dirname(abs);
    const collectRel = (spec) => {
      const resolved = path.posix.normalize(path.relative(root, path.resolve(dir, spec)).replaceAll(path.sep, '/'));
      if (!resolved || resolved === '.' || resolved === 'dashboard-ui' || resolved.startsWith('dashboard-ui/')) return;
      if (trackedSet.has(resolved) || trackedDirs.has(resolved)) deps.add(resolved);
    };
    for (const m of text.matchAll(IMPORT_RE)) collectRel(m[1]);
    for (const m of text.matchAll(REL_LITERAL_RE)) collectRel(m[1]);
    // Files that resolve the repo root (e.g. architecture-page.test.ts, updates.test.ts, release-notes.ts)
    // may pass repo-relative paths via helper arrays or variables.
    if (text.includes("'../..'") || text.includes('"../.."') || text.includes("path.resolve(root, '..')")) {
      for (const m of text.matchAll(QUOTED_PATH_RE)) {
        const target = path.posix.normalize(m[1]);
        if (!target || target === '.' || target === 'dashboard-ui' || target.startsWith('dashboard-ui/')) continue;
        if (trackedSet.has(target) || target === 'release-notes') deps.add(target);
      }
    }
  }
  return [...deps].sort();
}

test('dashboard.yml narrows path triggers without broad gateway/** (#1721)', () => {
  const doc = parseWorkflowYaml(fs.readFileSync(path.join(ROOT, '.github/workflows/dashboard.yml'), 'utf8'));
  const prPaths = doc.on?.pull_request?.paths ?? [];
  const pushPaths = doc.on?.push?.paths ?? [];
  assert.deepEqual(prPaths, pushPaths);
  assert.equal(prPaths.includes('gateway/**'), false);
  assert.equal(prPaths.includes('dashboard-ui/**'), true);
  assert.equal(prPaths.includes('.github/workflows/dashboard.yml'), true);
  assert.ok(Array.isArray(doc.on?.schedule) && doc.on.schedule.length >= 1, 'weekly schedule triggers Chrome layout tests');
});

test('every external file imported or read by dashboard-ui matches dashboard.yml paths', () => {
  const doc = parseWorkflowYaml(fs.readFileSync(path.join(ROOT, '.github/workflows/dashboard.yml'), 'utf8'));
  const patterns = doc.on?.pull_request?.paths ?? [];
  const deps = discoverDashboardExternalDeps();
  assert.ok(deps.length >= 10, `expected >= 10 external deps, got ${deps.length}`);
  for (const dep of deps) {
    assert.ok(
      patterns.some(pattern => matchesPathPattern(dep, pattern)),
      `${dep} is referenced by dashboard-ui/ but not covered by .github/workflows/dashboard.yml paths`,
    );
  }
});
