// Offline tests for orphan-test, test-script freeze, and src-scraping guardrails (#618, #1721).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import {
  ALLOWED_TEST_SCRIPTS,
  LEGACY_ROOT_TEST_HELPERS,
  LEGACY_SRC_READ_FILES,
  docScrapeProblems,
  orphanTestProblems,
  srcReadScrapeProblems,
  testScriptPolicyProblems,
} from './orphan-tests.mjs';

const file = (path, text) => ({ path, text });

test('a bare JS/TS file under test/ without test() is reported', () => {
  const problems = orphanTestProblems({
    files: [
      file('test/bare.ts', 'import assert from "node:assert/strict";\nassert.equal(1, 1);\n'),
      file('test/regex-only.ts', 'return /^a/.test(value) ? 1 : 0;\n'),
      file('test/latest.ts', 'latest("no");\ncontest("no");\n'),
      file('src/handler.ts', 'assert.equal(1, 1);\n'),
      file('test/note.md', 'no test call in markdown\n'),
      file('test/types.d.ts', 'export type Foo = string;\n'),
    ],
  });
  assert.deepEqual(problems, [
    'test/bare.ts: under test/ without node:test test(); wrap assertions in test() or move shared helpers to test/helpers/ or test/fixtures/',
    'test/regex-only.ts: under test/ without node:test test(); wrap assertions in test() or move shared helpers to test/helpers/ or test/fixtures/',
    'test/latest.ts: under test/ without node:test test(); wrap assertions in test() or move shared helpers to test/helpers/ or test/fixtures/',
  ]);
});

test('files with test(), fixtures, helpers, and runner-handled files are accepted', () => {
  const problems = orphanTestProblems({
    files: [
      file('test/ok.ts', "import test from 'node:test';\ntest('x', () => {});\n"),
      file('test/spaced.mts', 'test (\n  "name",\n  () => {}\n);\n'),
      file('test/helpers/util.ts', 'export const helper = () => 1;\n'),
      file('test/fixtures/sample.ts', 'export const fixture = 1;\n'),
      file(LEGACY_ROOT_TEST_HELPERS[0], 'export const legacyHelper = 1;\n'),
      file('test/edge-routes-bench.ts', 'console.log("manual bench");\n'),
    ],
  });
  assert.deepEqual(problems, []);
});

test('a LEGACY_ROOT_TEST_HELPERS file that grows a test() call must leave the allowlist', () => {
  const problems = orphanTestProblems({
    files: [file(LEGACY_ROOT_TEST_HELPERS[0], "import test from 'node:test';\ntest('now a real test', () => {});\n")],
  });
  assert.deepEqual(problems, [
    `${LEGACY_ROOT_TEST_HELPERS[0]}: listed in LEGACY_ROOT_TEST_HELPERS but calls test(; remove it from LEGACY_ROOT_TEST_HELPERS`,
  ]);
});

test('testScriptPolicyProblems freezes package.json test:* scripts', () => {
  assert.deepEqual(testScriptPolicyProblems({
    'start': 'tsx src/index.ts',
    'test': 'node scripts/ci/run-suites.mjs',
    'test:scheduler': 'node --test scheduler/test/*.test.js',
    'test:release-announcement': 'node --no-warnings --experimental-transform-types --import ./scripts/ts-loader.mjs --test test/release-announcement.ts',
  }), []);

  assert.deepEqual(testScriptPolicyProblems({
    'test:scheduler': 'node --test scheduler/test/*.test.js',
    'test:new-sprawl': 'node --test test/new-sprawl.ts',
  }), [
    'package.json: test:new-sprawl is not allowed; pnpm test auto-discovers offline tests (use node scripts/ci/run-suites.mjs <file> for targeted runs, #1721)',
  ]);
  assert.ok(ALLOWED_TEST_SCRIPTS.includes('test:release-announcement'));
});

test('srcReadScrapeProblems flags new readFileSync("src/...") tests while allowing imports and legacy files', () => {
  const problems = srcReadScrapeProblems({
    files: [
      file('test/new-scrape.ts', "import { readFileSync } from 'node:fs';\nconst code = readFileSync('src/brain.ts', 'utf8');\n"),
      file('dashboard-ui/test/new-ui-scrape.test.ts', 'import { readFileSync } from "node:fs";\nconst src = readFileSync("../src/lib/api.ts", "utf8");\n'),
      file('test/runtime-plus-fixture.ts', [
        '// readFileSync("src/ignored-comment.ts")',
        '/* readFileSync("../src/ignored-block.ts") */',
        "import { foo } from '../src/foo.js';",
        "import {\n  bar,\n} from '../src/bar.js';",
        "const f = readFileSync('test/fixtures/data.json', 'utf8');",
        "const mockFiles = { 'src/index.ts': 'export const a = 1;' };",
        "const entryMap = { worker: 'src/group-agent/worker.ts' };",
        "mock.module('../src/mocked.js', () => ({}));",
      ].join('\n')),
      file(LEGACY_SRC_READ_FILES[0], "const x = readFileSync('../src/legacy.ts', 'utf8');\n"),
    ],
  });
  assert.deepEqual(problems, [
    'test/new-scrape.ts: reads src/ source text with readFileSync; test runtime behavior instead of scraping source files (#1721)',
    'dashboard-ui/test/new-ui-scrape.test.ts: reads src/ source text with readFileSync; test runtime behavior instead of scraping source files (#1721)',
  ]);
});

test('checkStaleAllowlist ratchets removed or cleaned allowlist entries', () => {
  const cleanLegacyProblems = srcReadScrapeProblems({
    files: [file(LEGACY_SRC_READ_FILES[0], "import { ok } from '../src/ok.ts';\nconst x = 1;\n")],
    checkStaleAllowlist: true,
  });
  assert.ok(cleanLegacyProblems.some(msg => msg.startsWith(`${LEGACY_SRC_READ_FILES[0]}: listed in LEGACY_SRC_READ_FILES`)));

  const missingHelperProblems = orphanTestProblems({
    files: [],
    checkStaleAllowlist: true,
  });
  assert.equal(missingHelperProblems.length, LEGACY_ROOT_TEST_HELPERS.length);
  assert.ok(missingHelperProblems[0].includes('listed in LEGACY_ROOT_TEST_HELPERS'));
});

test('docScrapeProblems blocks reading markdown docs while allowing runtime corpus, release-notes, and published jiajia skill', () => {
  const analytics = `docs${'/'}` + 'analytics.md';
  const problems = docScrapeProblems({
    files: [
      file('dashboard-ui/test/bad.test.ts', `import fs from "node:fs";\nfs.readFileSync(new URL("../../${analytics}", import.meta.url), "utf8");\n`),
      file('reports/test/config.test.js', 'import fs from "node:fs";\nimport path from "node:path";\nfs.readFileSync(path.join(root, "README.md"), "utf8");\n'),
      file('test/scripts/bad.ts', 'import { readFileSync } from "node:fs";\n["connector/README.md"].map(f => readFileSync(f, "utf8"));\n'),
      file('gateway/test/agent-skills.test.js', 'import { readFileSync } from "node:fs";\nconst p = new URL("../../skills/jiajia/SKILL.md", import.meta.url);\nreadFileSync(p, "utf8");\n'),
      file('test/self-help.ts', 'import { readFileSync } from "node:fs";\nreadFileSync(new URL("../corpus/about-usage.md", import.meta.url), "utf8");\n'),
      file('dashboard-ui/test/updates.test.ts', 'import { readFileSync } from "node:fs";\nreadFileSync("release-notes/v0.2.4.md", "utf8");\n'),
      file('test/mock-only.ts', 'import { readFileSync } from "node:fs";\nconst fixtures = { "connector/README.md": "x" };\nreadFileSync("package.json", "utf8");\n'),
    ],
  });
  assert.deepEqual(problems, [
    'dashboard-ui/test/bad.test.ts: reads Markdown documentation with readFileSync; test runtime behavior or config instead of scraping .md docs',
    'reports/test/config.test.js: reads Markdown documentation with readFileSync; test runtime behavior or config instead of scraping .md docs',
    'test/scripts/bad.ts: reads Markdown documentation with readFileSync; test runtime behavior or config instead of scraping .md docs',
  ]);
});

test('tracked repo satisfies orphan-test, script-policy, src-scrape, and doc-scrape guardrails', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const tracked = execFileSync('git', ['ls-files', '-z', 'test', 'dashboard-ui/test', 'gateway/test', 'reports/test', 'scheduler/test'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const testFiles = tracked
    .filter(path => /^test\/.+\.(?:[cm]?[jt]sx?)$/.test(path) && fs.existsSync(path))
    .map(path => ({ path, text: fs.readFileSync(path, 'utf8') }));
  const scrapeFiles = tracked
    .filter(path => /^(?:test|dashboard-ui\/test)\/.+\.(?:[cm]?[jt]sx?)$/.test(path) && fs.existsSync(path))
    .map(path => ({ path, text: fs.readFileSync(path, 'utf8') }));
  const docScrapeFiles = tracked
    .filter(path => /^(?:test|dashboard-ui\/test|gateway\/test|reports\/test|scheduler\/test)\/.+\.(?:[cm]?[jt]sx?)$/.test(path) && fs.existsSync(path))
    .map(path => ({ path, text: fs.readFileSync(path, 'utf8') }));

  assert.deepEqual(orphanTestProblems({ files: testFiles, checkStaleAllowlist: true }), []);
  assert.deepEqual(testScriptPolicyProblems(pkg.scripts), []);
  assert.deepEqual(srcReadScrapeProblems({ files: scrapeFiles, checkStaleAllowlist: true }), []);
  assert.deepEqual(docScrapeProblems({ files: docScrapeFiles }), []);
});
