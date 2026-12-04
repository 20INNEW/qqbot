// Light Harness anti-rot guardrails:
// 1. No docs/ directory sprawl (repo harness lives in AGENTS.md, CONTRIBUTING.md, .agents/skills/*).
// 2. No subdirectory prose markdown docs outside allowlisted runtime/harness/template/vendor paths (0-doc repo).
// 3. UTF-8 byte-size ratchets on AGENTS.md, CONTRIBUTING.md, and every .agents/skills/*/SKILL.md.
// 4. No dead local docs/*.md (or docs/examples/*.jsonc) references in tracked text files (external URLs allowed).

export const HARNESS_BYTE_LIMITS = {
  'AGENTS.md': 2048,
  'CONTRIBUTING.md': 3584,
};

export const SKILL_BYTE_LIMIT = 4096;

export const LEGACY_SKILL_BYTE_LIMITS = {
  '.agents/skills/ci-check/SKILL.md': 8500,
};

const SKILL_FILE = /^\.agents\/skills\/[^/]+\/SKILL\.md$/;
// Upstream hash-locked read-only copies from Joye-Co/jiajia-mcp (verified by gateway/test/mcp-vendor.test.js).
const READONLY_VENDOR_JSON = /^gateway\/vendor\/jiajia-mcp\/[^/]+\.json$/;
const EXTERNAL_URL = /https?:\/\/[^\s'"`)\]>]+/gi;
const LOCAL_DOCS_REF = /(?<![A-Za-z0-9_/-])(?:\.\.\/)*docs\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:md|jsonc?)\b/i;

const SUBDIR_ALLOWED_MD = [
  /^\.agents\/skills\/[^/]+\/SKILL\.md$/,
  /^\.github\/(?:ISSUE_TEMPLATE\/)?[^/]+\.md$/,
  /^corpus\/[^/]+\.md$/,
  /^skills\/[^/]+\/SKILL\.md$/,
  /^release-notes\/v[^/]+\.md$/,
  /^dashboard-ui\/release-history\/v[^/]+\.md$/,
  /^gateway\/vendor\/jiajia-mcp\/README\.md$/,
];

export function docsSprawlProblems(trackedFiles) {
  const problems = [];
  for (const file of trackedFiles) {
    if (typeof file === 'string' && file.startsWith('docs/')) {
      problems.push(`${file}: docs/ directory is retired; keep repo-level invariants in AGENTS.md, CONTRIBUTING.md, or .agents/skills/*/SKILL.md`);
    }
  }
  return problems;
}

export function subdirMarkdownProblems(trackedFiles) {
  const problems = [];
  for (const file of trackedFiles) {
    if (typeof file !== 'string') continue;
    if (!file.includes('/') || !file.endsWith('.md') || file.startsWith('docs/')) continue;
    if (!SUBDIR_ALLOWED_MD.some(re => re.test(file))) {
      problems.push(`${file}: subdirectory markdown docs are retired (0-doc repo); keep user-facing overview in root README.md and invariants in inline comments, tests, or .agents/skills/*/SKILL.md`);
    }
  }
  return problems;
}

export function harnessSizeProblems({ files }) {
  const problems = [];
  for (const file of files) {
    if (!file || typeof file.path !== 'string' || typeof file.text !== 'string') continue;
    let limit;
    if (Object.prototype.hasOwnProperty.call(HARNESS_BYTE_LIMITS, file.path)) {
      limit = HARNESS_BYTE_LIMITS[file.path];
    } else if (Object.prototype.hasOwnProperty.call(LEGACY_SKILL_BYTE_LIMITS, file.path)) {
      limit = LEGACY_SKILL_BYTE_LIMITS[file.path];
    } else if (SKILL_FILE.test(file.path)) {
      limit = SKILL_BYTE_LIMIT;
    } else {
      continue;
    }
    const bytes = Buffer.byteLength(file.text, 'utf8');
    if (bytes > limit) {
      problems.push(`${file.path}: ${bytes} bytes exceeds Light Harness limit of ${limit} bytes (trim restatement or cached external state; keep only non-queryable invariants and live query pointers)`);
    }
  }
  return problems;
}

export function deadDocsReferenceProblems({ files }) {
  const problems = [];
  for (const file of files) {
    if (!file || typeof file.path !== 'string' || typeof file.text !== 'string') continue;
    if (READONLY_VENDOR_JSON.test(file.path)) continue;
    const lines = file.text.split('\n');
    lines.forEach((line, index) => {
      const withoutUrls = line.replace(EXTERNAL_URL, '');
      const match = LOCAL_DOCS_REF.exec(withoutUrls);
      if (match) {
        problems.push(`${file.path}:${index + 1}: dead local reference "${match[0]}" (docs/ is retired; replace with inline Why or .agents/skills/<name>/SKILL.md)`);
      }
    });
  }
  return problems;
}
