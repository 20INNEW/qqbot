// Offline unit tests for the Light Harness anti-rot guardrails.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HARNESS_BYTE_LIMITS,
  LEGACY_SKILL_BYTE_LIMITS,
  SKILL_BYTE_LIMIT,
  deadDocsReferenceProblems,
  docsSprawlProblems,
  harnessSizeProblems,
  subdirMarkdownProblems,
} from './light-harness.mjs';

const d = name => `docs${'/'}${name}`;

test('docsSprawlProblems rejects any tracked file under docs/', () => {
  assert.deepEqual(docsSprawlProblems(['AGENTS.md', 'CONTRIBUTING.md', '.agents/skills/repo-harness/SKILL.md', 'src/index.ts']), []);
  const problems = docsSprawlProblems(['README.md', d('analytics.md'), d('examples/pi-harness/wrangler.jsonc')]);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /docs\/ directory is retired/);
  assert.match(problems[1], /wrangler\.jsonc/);
});

test('subdirMarkdownProblems rejects subdirectory prose docs while allowing runtime/harness/vendor paths', () => {
  assert.deepEqual(subdirMarkdownProblems([
    'README.md',
    'README.en.md',
    'CONTRIBUTING.md',
    '.agents/skills/vps-ops/SKILL.md',
    '.github/ISSUE_TEMPLATE/bug.md',
    '.github/pull_request_template.md',
    'corpus/about-bot.md',
    'skills/jiajia/SKILL.md',
    'release-notes/v0.5.0.md',
    'dashboard-ui/release-history/v0.1.0.md',
    'gateway/vendor/jiajia-mcp/README.md',
  ]), []);

  const bad = subdirMarkdownProblems([
    'gateway/README.md',
    'deploy/README.md',
    'dashboard-ui/README.md',
    'native-strict/UPGRADE.md',
    d('retired.md'),
  ]);
  assert.equal(bad.length, 4);
  assert.match(bad[0], /gateway\/README\.md: subdirectory markdown docs are retired/);
  assert.match(bad[1], /deploy\/README\.md: subdirectory markdown docs are retired/);
});

test('harnessSizeProblems enforces UTF-8 byte caps on root harness and skills', () => {
  assert.equal(HARNESS_BYTE_LIMITS['AGENTS.md'], 2048);
  assert.equal(HARNESS_BYTE_LIMITS['CONTRIBUTING.md'], 3584);
  assert.equal(SKILL_BYTE_LIMIT, 4096);
  assert.equal(LEGACY_SKILL_BYTE_LIMITS['.agents/skills/ci-check/SKILL.md'], 8500);

  const ok = harnessSizeProblems({
    files: [
      { path: 'AGENTS.md', text: 'a'.repeat(2048) },
      { path: 'CONTRIBUTING.md', text: 'b'.repeat(3584) },
      { path: '.agents/skills/vps-ops/SKILL.md', text: 'c'.repeat(4096) },
      { path: '.agents/skills/ci-check/SKILL.md', text: 'd'.repeat(8500) },
      { path: 'README.md', text: 'x'.repeat(20000) },
    ],
  });
  assert.deepEqual(ok, []);

  // Multi-byte UTF-8 characters (3 bytes each in UTF-8) count by byte length, not JS string length.
  const over = harnessSizeProblems({
    files: [
      { path: 'AGENTS.md', text: '汉'.repeat(700) }, // 2100 bytes > 2048
      { path: 'CONTRIBUTING.md', text: 'b'.repeat(3585) },
      { path: '.agents/skills/new-skill/SKILL.md', text: 'c'.repeat(4097) },
      { path: '.agents/skills/ci-check/SKILL.md', text: 'd'.repeat(8501) },
    ],
  });
  assert.equal(over.length, 4);
  assert.match(over[0], /^AGENTS\.md: 2100 bytes exceeds Light Harness limit of 2048 bytes/);
  assert.match(over[1], /^CONTRIBUTING\.md: 3585 bytes exceeds Light Harness limit of 3584 bytes/);
  assert.match(over[2], /^\.agents\/skills\/new-skill\/SKILL\.md: 4097 bytes exceeds Light Harness limit of 4096 bytes/);
  assert.match(over[3], /^\.agents\/skills\/ci-check\/SKILL\.md: 8501 bytes exceeds Light Harness limit of 8500 bytes/);
});

test('deadDocsReferenceProblems flags local docs references while allowing external URLs and routes', () => {
  const clean = deadDocsReferenceProblems({
    files: [
      {
        path: 'src/example.ts',
        text: [
          '// External repo contract: https://github.com/Joye-Co/jiajia-mcp/blob/main/' + d('mcp.md'),
          '// Third-party docs URL: https://example.org/docs/some/path?x=1',
          'const route = "/docs/a/b";',
          '// Live guidance: .agents/skills/vps-ops/SKILL.md',
        ].join('\n'),
      },
      {
        path: 'gateway/vendor/jiajia-mcp/compat.json',
        text: `{"$comment": "和 ${d('mcp.md')} 一致"}`,
      },
    ],
  });
  assert.deepEqual(clean, []);

  const dirty = deadDocsReferenceProblems({
    files: [
      {
        path: 'src/bad.ts',
        text: [
          `// 见 ${d('cloudflare.md')}「决定」`,
          `const p = '../../${d('analytics.md')}';`,
          `// see ${d('examples/pi-harness/wrangler.jsonc')}`,
        ].join('\n'),
      },
    ],
  });
  assert.equal(dirty.length, 3);
  assert.match(dirty[0], /^src\/bad\.ts:1: dead local reference/);
  assert.match(dirty[1], /^src\/bad\.ts:2: dead local reference/);
  assert.match(dirty[2], /^src\/bad\.ts:3: dead local reference/);
});
