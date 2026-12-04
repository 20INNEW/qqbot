import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { analyzeTestSuite, formatAuditReport } from './audit-tests.mjs';

test('analyzeTestSuite computes ratios, @temporary retirement readiness, subprocess spawners, and clusters', () => {
  const report = analyzeTestSuite({
    trackedFiles: [
      { path: 'src/a.ts', text: 'export const a = 1;\nexport const b = 2;\n' },
      { path: 'src/live.ts', text: 'export const live = true;\n' },
      {
        path: 'test/old-cutover.ts',
        text: '// @temporary: #1723 transitional test covering src/retired.ts\nimport test from "node:test";\ntest("x", () => {});\n',
      },
      {
        path: 'test/active-cutover.ts',
        text: '// @temporary: #1723 transitional test covering src/live.ts\nimport test from "node:test";\ntest("y", () => {});\n',
      },
      {
        path: 'test/matrix-heavy.ts',
        text: 'import { execFile } from "node:child_process";\nexecFile("node");\nexecFile("node");\n',
      },
      { path: 'dashboard-ui/src/App.tsx', text: 'export function App() { return null; }\n' },
      {
        path: 'dashboard-ui/test/app.test.ts',
        text: 'import fs from "node:fs";\nfs.existsSync("../src/Old.tsx"); // false\n',
      },
    ],
  });

  assert.equal(report.volumes.root.srcFiles, 2);
  assert.equal(report.volumes.root.srcLines, 3);
  assert.equal(report.volumes.root.testFiles, 3);
  assert.equal(report.volumes.dashboardUi.testFiles, 1);

  assert.equal(report.temporary.length, 2);
  const retired = report.temporary.find(t => t.file === 'test/old-cutover.ts');
  const active = report.temporary.find(t => t.file === 'test/active-cutover.ts');
  assert.equal(retired?.readyToDelete, true);
  assert.deepEqual(retired?.missingTargets, ['src/retired.ts']);
  assert.equal(active?.readyToDelete, false);

  assert.equal(report.hotspots.subprocessSpawners.length, 1);
  assert.equal(report.hotspots.subprocessSpawners[0].callSites, 2);
  assert.deepEqual(report.hotspots.tombstoneSignals, ['dashboard-ui/test/app.test.ts']);

  const md = formatAuditReport(report);
  assert.match(md, /READY_TO_DELETE \(missing: src\/retired\.ts\)/);
  assert.match(md, /\[active\] test\/active-cutover\.ts/);
});

test('audit-tests CLI runs cleanly against the repository and emits valid JSON', () => {
  const raw = execFileSync(process.execPath, ['scripts/ci/audit-tests.mjs', '--json'], { encoding: 'utf8' });
  const parsed = JSON.parse(raw);
  assert.equal(typeof parsed.volumes.root.testLines, 'number');
  assert.equal(typeof parsed.allowlists.legacySrcReadFiles.total, 'number');
  assert.equal(Array.isArray(parsed.allowlists.legacySrcReadFiles.stale), true);
  assert.equal(parsed.allowlists.legacySrcReadFiles.stale.length, 0);
});
