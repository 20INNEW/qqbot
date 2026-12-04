// Offline tests for Phase 4 D1 Schema Governance guardrails.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { schemaGovernanceProblems } from './schema-governance.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const mig = (name, sql) => ({ name, sql });

test('grandfathers 0001-0087 for DDL rules while still enforcing migration syntax rules', () => {
  const problems = schemaGovernanceProblems({
    migrations: [
      mig('0087_legacy.sql', 'CREATE TABLE legacy (userId TEXT, grp TEXT, created INTEGER);'),
    ],
  });
  assert.deepEqual(problems, []);

  const badSyntax = schemaGovernanceProblems({
    migrations: [
      mig('0050_bad.sql', 'PRAGMA foreign_keys = OFF;\nINSERT INTO t (a) VALUES (1);'),
    ],
  });
  assert.equal(badSyntax.length, 2);
  assert.match(badSyntax[0], /INSERT \.\.\. VALUES/);
  assert.match(badSyntax[1], /PRAGMA/);
});

test('enforces STRICT and explicit PRIMARY KEY on non-FTS5 CREATE TABLE >= 0088', () => {
  const problems = schemaGovernanceProblems({
    migrations: [
      mig('0088_no_strict_no_pk.sql', 'CREATE TABLE bad_tbl (id TEXT NOT NULL, updated_at TEXT NOT NULL);'),
      mig('0088_fts.sql', "CREATE VIRTUAL TABLE ok_fts USING fts5(body, tokenize='trigram');"),
      mig('0088_ok.sql', 'CREATE TABLE ok_tbl (id TEXT PRIMARY KEY, updated_at TEXT NOT NULL) STRICT;'),
    ],
  });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /STRICT/);
  assert.match(problems[1], /PRIMARY KEY/);
});

test('rejects rigid CHECK(... IN (...)) except boolean IN (0, 1) unless schema-check-allow annotated', () => {
  const problems = schemaGovernanceProblems({
    migrations: [
      mig('0088_checks.sql', [
        'CREATE TABLE check_test (',
        '  id TEXT PRIMARY KEY,',
        '  enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),',
        '  flipped INTEGER NOT NULL CHECK(flipped IN (1, 0)),',
        "  status TEXT NOT NULL CHECK(status IN ('open', 'closed')),",
        "  key TEXT NOT NULL CHECK(key IN ('only_one')),",
        "  allowed_kind TEXT NOT NULL CHECK(allowed_kind IN ('a', 'b')), -- schema-check-allow: fixed internal protocol tag",
        '  -- schema-check-allow: legacy finite state machine',
        "  above_allowed TEXT NOT NULL CHECK(above_allowed IN ('x', 'y')),",
        "  msg TEXT NOT NULL CHECK(msg != 'value in (1, 2)')",
        ') STRICT;',
      ].join('\n')),
    ],
  });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /0088_checks\.sql:5:.*CHECK\(\.\.\. IN/);
  assert.match(problems[1], /0088_checks\.sql:6:.*CHECK\(\.\.\. IN/);
});

test('enforces naming and type hygiene on >= 0088 tables and ALTER TABLE ADD COLUMN', () => {
  const problems = schemaGovernanceProblems({
    migrations: [
      mig('0089_naming.sql', [
        'CREATE TABLE naming_bad (',
        '  id TEXT PRIMARY KEY,',
        '  camelCaseCol TEXT NOT NULL,',
        '  grp INTEGER NOT NULL,',
        '  chat TEXT NOT NULL,',
        '  sourceGroup TEXT NOT NULL,',
        '  userId TEXT NOT NULL,',
        '  t TEXT NOT NULL,',
        '  time INTEGER NOT NULL,',
        '  created TEXT NOT NULL,',
        '  group_id TEXT NOT NULL,',
        '  created_at INTEGER NOT NULL,',
        '  updated_at INTEGER NOT NULL,',
        '  deleted_at INTEGER,',
        '  lease_until TEXT NOT NULL,',
        '  expires_at TEXT NOT NULL,',
        '  day INTEGER NOT NULL,',
        '  week INTEGER NOT NULL',
        ') STRICT;',
        'ALTER TABLE existing ADD COLUMN BadCol TEXT;',
      ].join('\n')),
    ],
  });

  const joined = problems.join('\n');
  assert.match(joined, /camelCaseCol: column name must be snake_case/);
  assert.match(joined, /ambiguous column name "grp"/);
  assert.match(joined, /ambiguous column name "chat"/);
  assert.match(joined, /ambiguous column name "sourceGroup"/);
  assert.match(joined, /ambiguous column name "userId"/);
  assert.match(joined, /ambiguous column name "t"/);
  assert.match(joined, /ambiguous column name "time"/);
  assert.match(joined, /ambiguous column name "created"/);
  assert.match(joined, /group_id TEXT is forbidden/);
  assert.match(joined, /created_at must be TEXT/);
  assert.match(joined, /updated_at must be TEXT/);
  assert.match(joined, /deleted_at must be TEXT/);
  assert.match(joined, /lease_until must be INTEGER/);
  assert.match(joined, /expires_at must be INTEGER/);
  assert.match(joined, /day must be TEXT/);
  assert.match(joined, /week must be TEXT/);
  assert.match(joined, /existing\.BadCol: column name must be snake_case/);
  assert.equal(problems.length, 17);
});

test('accepts compliant group_id INTEGER, group_hash TEXT, ISO *_at TEXT, and integer leases', () => {
  const problems = schemaGovernanceProblems({
    migrations: [
      mig('0089_good.sql', [
        'CREATE TABLE naming_good (',
        '  id TEXT PRIMARY KEY,',
        '  group_id INTEGER NOT NULL,',
        '  group_hash TEXT NOT NULL,',
        '  created_at TEXT NOT NULL,',
        '  updated_at TEXT NOT NULL,',
        '  deleted_at TEXT,',
        '  lease_until INTEGER NOT NULL,',
        '  expires_at INTEGER NOT NULL,',
        '  day TEXT NOT NULL,',
        '  week TEXT NOT NULL',
        ') STRICT;',
      ].join('\n')),
    ],
  });
  assert.deepEqual(problems, []);
});

test('enforces foreign-key index check on >= 0088 tables', () => {
  const bad = schemaGovernanceProblems({
    migrations: [
      mig('0090_fk_bad.sql', [
        'CREATE TABLE fk_bad (',
        '  day TEXT NOT NULL,',
        '  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,',
        '  parent_id TEXT REFERENCES users(id),',
        '  other_id TEXT REFERENCES users(id),',
        '  PRIMARY KEY (day, user_id)',
        ') STRICT;',
        'CREATE INDEX fk_bad_partial ON fk_bad(parent_id) WHERE day > "2026-01-01";',
      ].join('\n')),
    ],
  });
  assert.equal(bad.length, 3);
  assert.match(bad.join('\n'), /fk_bad\(user_id\)/);
  assert.match(bad.join('\n'), /fk_bad\(parent_id\)/);
  assert.match(bad.join('\n'), /fk_bad\(other_id\)/);

  const good = schemaGovernanceProblems({
    migrations: [
      mig('0090_fk_good.sql', [
        'CREATE TABLE fk_pk (',
        '  account_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE',
        ') STRICT;',
        'CREATE TABLE fk_leading_pk (',
        '  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,',
        '  day TEXT NOT NULL,',
        '  PRIMARY KEY (user_id, day)',
        ') STRICT;',
        'CREATE TABLE fk_unique (',
        '  id TEXT PRIMARY KEY,',
        '  user_id TEXT NOT NULL UNIQUE REFERENCES users(id)',
        ') STRICT;',
        'CREATE TABLE fk_idx (',
        '  id TEXT PRIMARY KEY,',
        '  user_id TEXT REFERENCES users(id),',
        '  other_id TEXT NOT NULL,',
        '  FOREIGN KEY (other_id) REFERENCES users(id)',
        ') STRICT;',
        'CREATE INDEX fk_idx_user ON fk_idx(user_id) WHERE user_id IS NOT NULL;',
        'CREATE INDEX fk_idx_other ON fk_idx(other_id, id);',
      ].join('\n')),
    ],
  });
  assert.deepEqual(good, []);

  const alterBad = schemaGovernanceProblems({
    migrations: [
      mig('0090_alter_fk_bad.sql', 'ALTER TABLE child ADD COLUMN owner_id TEXT REFERENCES users(id);'),
    ],
  });
  assert.equal(alterBad.length, 1);
  assert.match(alterBad[0], /child\(owner_id\): foreign-key REFERENCES column must be indexed/);
});

test('enforces anti-micro-table guard for >= 0090 while allowing kv_state, job_leases, rate_counters', () => {
  const problems = schemaGovernanceProblems({
    migrations: [
      mig('0088_core.sql', [
        'CREATE TABLE kv_state (namespace TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (namespace, key)) STRICT;',
        'CREATE TABLE job_leases (job_name TEXT PRIMARY KEY, owner TEXT NOT NULL, lease_until INTEGER NOT NULL, updated_at TEXT NOT NULL) STRICT;',
      ].join('\n')),
      mig('0089_rates.sql', [
        'CREATE TABLE rate_counters (namespace TEXT NOT NULL, subject TEXT NOT NULL, window TEXT NOT NULL, count INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (namespace, subject, window)) STRICT;',
        'CREATE TABLE legacy_0089_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;',
      ].join('\n')),
      mig('0090_micro.sql', [
        'CREATE TABLE feature_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;',
        'CREATE TABLE api_counters (id TEXT PRIMARY KEY, count INTEGER NOT NULL) STRICT;',
        'CREATE TABLE user_quota (id TEXT PRIMARY KEY, count INTEGER NOT NULL) STRICT;',
        'CREATE TABLE search_hits (id TEXT PRIMARY KEY, count INTEGER NOT NULL) STRICT;',
        'CREATE TABLE sync_lease (id TEXT PRIMARY KEY, lease_until INTEGER NOT NULL) STRICT;',
        'CREATE TABLE job_leases_extra_leases (id TEXT PRIMARY KEY, lease_until INTEGER NOT NULL) STRICT;',
        'CREATE TABLE kv_state (namespace TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (namespace, key)) STRICT;',
      ].join('\n')),
    ],
  });
  assert.equal(problems.length, 6);
  for (const name of ['feature_meta', 'api_counters', 'user_quota', 'search_hits', 'sync_lease', 'job_leases_extra_leases']) {
    assert.match(problems.join('\n'), new RegExp(`micro-table "${name}" is forbidden`));
  }
});

test('checks test/account-d1-schema.ts and test/entries-d1-schema.ts syntax rules (no PRAGMA, BEGIN, COMMIT, INSERT VALUES, INSERT OR IGNORE)', () => {
  const problems = schemaGovernanceProblems({
    migrations: [
      mig('0091_bad_syntax.sql', [
        'BEGIN;',
        'PRAGMA defer_foreign_keys = ON;',
        "INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('a', 'b', 'c', '2026-01-01T00:00:00.000Z');",
        "INSERT OR IGNORE INTO kv_state (namespace, key, value, updated_at) SELECT 'a', 'b', 'c', '2026-01-01T00:00:00.000Z';",
        'COMMIT;',
      ].join('\n')),
      mig('0091_good_syntax.sql', [
        "INSERT INTO kv_state (namespace, key, value, updated_at) SELECT 'a', 'b', 'c', '2026-01-01T00:00:00.000Z' ON CONFLICT(namespace, key) DO NOTHING;",
        'CREATE TRIGGER good_trg AFTER INSERT ON kv_state BEGIN SELECT 1; END;',
      ].join('\n')),
    ],
  });
  const joined = problems.join('\n');
  assert.match(joined, /INSERT OR IGNORE/);
  assert.match(joined, /INSERT \.\.\. VALUES/);
  assert.match(joined, /PRAGMA/);
  assert.match(joined, /BEGIN/);
  assert.match(joined, /COMMIT/);
  assert.doesNotMatch(joined, /0091_good_syntax\.sql/);
});

test('planned Phase 4 migrations 0088-0092 pass all schema governance rules', () => {
  const problems = schemaGovernanceProblems({
    migrations: [
      mig('0088_unified_kv_and_leases.sql', [
        'CREATE TABLE kv_state (',
        '  namespace TEXT NOT NULL CHECK(length(namespace) BETWEEN 1 AND 64),',
        '  key TEXT NOT NULL CHECK(length(key) BETWEEN 1 AND 128),',
        '  value TEXT NOT NULL,',
        '  updated_at TEXT NOT NULL,',
        '  PRIMARY KEY (namespace, key)',
        ') STRICT;',
        'CREATE TABLE job_leases (',
        '  job_name TEXT PRIMARY KEY CHECK(length(job_name) BETWEEN 1 AND 80),',
        '  owner TEXT NOT NULL CHECK(length(owner) BETWEEN 1 AND 128),',
        '  lease_until INTEGER NOT NULL CHECK(lease_until >= 0),',
        '  cursor TEXT,',
        '  updated_at TEXT NOT NULL',
        ') STRICT;',
        'CREATE INDEX job_leases_until ON job_leases(lease_until);',
        "INSERT INTO kv_state (namespace, key, value, updated_at) SELECT 'cloud_content', key, value, '2026-01-01T00:00:00.000Z' FROM cloud_content_meta ON CONFLICT(namespace, key) DO NOTHING;",
      ].join('\n')),
      mig('0089_unified_rate_counters.sql', [
        'CREATE TABLE rate_counters (',
        '  namespace TEXT NOT NULL CHECK(length(namespace) BETWEEN 1 AND 48),',
        '  subject TEXT NOT NULL CHECK(length(subject) BETWEEN 1 AND 160),',
        '  window TEXT NOT NULL CHECK(length(window) BETWEEN 1 AND 32),',
        '  count INTEGER NOT NULL DEFAULT 0 CHECK(count >= 0),',
        '  meta TEXT,',
        '  expires_at INTEGER NOT NULL CHECK(expires_at >= 0),',
        '  PRIMARY KEY (namespace, subject, window)',
        ') STRICT;',
        'CREATE INDEX rate_counters_expires ON rate_counters(expires_at);',
        'CREATE INDEX rate_counters_ns_window ON rate_counters(namespace, window);',
      ].join('\n')),
      mig('0090_unified_contributors.sql', [
        'CREATE TABLE contributor_profiles (',
        '  account_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,',
        '  qq_id INTEGER CHECK(qq_id IS NULL OR qq_id > 0),',
        '  label TEXT CHECK(label IS NULL OR length(label) BETWEEN 1 AND 32),',
        '  attribution_name TEXT CHECK(attribution_name IS NULL OR length(attribution_name) BETWEEN 1 AND 64),',
        '  attribution_name_key TEXT UNIQUE CHECK(attribution_name_key IS NULL OR length(attribution_name_key) BETWEEN 1 AND 64),',
        '  attribution_link TEXT CHECK(attribution_link IS NULL OR length(attribution_link) <= 300),',
        '  attribution_enabled INTEGER NOT NULL DEFAULT 0 CHECK(attribution_enabled IN (0, 1)),',
        '  level_hidden INTEGER NOT NULL DEFAULT 0 CHECK(level_hidden IN (0, 1)),',
        '  seen_rank INTEGER NOT NULL DEFAULT 0 CHECK(seen_rank >= 0),',
        '  updated_at TEXT NOT NULL',
        ') STRICT;',
        'CREATE INDEX contributor_profiles_label ON contributor_profiles(label) WHERE label IS NOT NULL;',
        'CREATE INDEX contributor_profiles_qq ON contributor_profiles(qq_id) WHERE qq_id IS NOT NULL;',
        'CREATE TABLE contributor_stats (',
        '  label TEXT PRIMARY KEY CHECK(length(label) BETWEEN 1 AND 32),',
        '  rank INTEGER NOT NULL DEFAULT 0 CHECK(rank >= 0),',
        '  months INTEGER NOT NULL DEFAULT 0 CHECK(months >= 0),',
        '  ranked_up_on TEXT,',
        '  score REAL NOT NULL DEFAULT 0 CHECK(score >= 0),',
        '  answer INTEGER NOT NULL DEFAULT 0 CHECK(answer >= 0),',
        '  useful INTEGER NOT NULL DEFAULT 0 CHECK(useful >= 0),',
        '  correction INTEGER NOT NULL DEFAULT 0 CHECK(correction >= 0),',
        '  interview INTEGER NOT NULL DEFAULT 0 CHECK(interview >= 0),',
        '  updated_at TEXT NOT NULL',
        ') STRICT;',
        'CREATE INDEX contributor_stats_rank ON contributor_stats(rank, score DESC);',
      ].join('\n')),
      mig('0091_unified_topics_and_review.sql', [
        'CREATE TABLE topic_classify_queue (',
        '  kind TEXT NOT NULL CHECK(length(kind) BETWEEN 1 AND 24),',
        '  content_id TEXT NOT NULL CHECK(length(content_id) BETWEEN 1 AND 64),',
        "  status TEXT NOT NULL DEFAULT 'seen' CHECK(length(status) BETWEEN 1 AND 24),",
        '  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),',
        '  updated_at TEXT NOT NULL,',
        '  PRIMARY KEY (kind, content_id)',
        ') STRICT;',
        'CREATE INDEX topic_classify_queue_status ON topic_classify_queue(status, kind);',
        'CREATE TABLE review_overrides (',
        '  kind TEXT NOT NULL CHECK(length(kind) BETWEEN 1 AND 24),',
        '  id TEXT NOT NULL CHECK(length(id) BETWEEN 1 AND 64),',
        '  approved INTEGER NOT NULL CHECK(approved IN (0, 1)),',
        "  source TEXT NOT NULL DEFAULT 'override' CHECK(length(source) BETWEEN 1 AND 24),",
        '  updated_at TEXT NOT NULL,',
        '  PRIMARY KEY (kind, id)',
        ') STRICT;',
        'CREATE INDEX review_overrides_kind_approved ON review_overrides(kind, approved);',
        'ALTER TABLE review_audit ADD COLUMN line_hash TEXT;',
        'CREATE UNIQUE INDEX review_audit_line_hash ON review_audit(line_hash) WHERE line_hash IS NOT NULL;',
      ].join('\n')),
      mig('0092_domain_projection_revisions.sql', [
        'CREATE TABLE projection_revisions (',
        '  domain TEXT PRIMARY KEY CHECK(length(domain) BETWEEN 1 AND 32),',
        '  n INTEGER NOT NULL DEFAULT 0 CHECK(n >= 0),',
        '  updated_at TEXT NOT NULL',
        ') STRICT;',
        'DROP TRIGGER IF EXISTS public_messages_rev_i;',
      ].join('\n')),
    ],
  });
  assert.deepEqual(problems, []);
});

test('enforces expanded micro-table suffix guard on >= 0094 tables', () => {
  const suffixes = ['views', 'blocks', 'hits', 'marks', 'seen', 'backfill', 'models', 'watch', 'visits'];
  const stmts = suffixes.map(s => `CREATE TABLE feature_${s} (id TEXT PRIMARY KEY) STRICT;`);
  stmts.push('ALTER TABLE old_tbl RENAME TO renamed_watch;');
  const problems = schemaGovernanceProblems({
    migrations: [mig('0094_micro_expanded.sql', stmts.join('\n'))],
  });
  assert.equal(problems.length, suffixes.length + 1);
  for (const s of suffixes) {
    assert.match(problems.join('\n'), new RegExp(`micro-table "feature_${s}" is forbidden`));
  }
  assert.match(problems.join('\n'), /micro-table "renamed_watch" is forbidden/);
});

test('enforces qq_id INTEGER and user_id TEXT REFERENCES users(id) on >= 0094 migrations', () => {
  // < 0094 is grandfathered for the identity-column split rule
  const legacy = schemaGovernanceProblems({
    migrations: [
      mig('0093_legacy_identity.sql', [
        'CREATE TABLE legacy_ident (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, qq_id TEXT) STRICT;',
        'CREATE TABLE legacy_unreferenced (id TEXT PRIMARY KEY, user_id TEXT NOT NULL) STRICT;',
      ].join('\n')),
    ],
  });
  assert.deepEqual(legacy, []);

  // >= 0094 rejects user_id INTEGER, unreferenced user_id TEXT, wrong REFERENCES target, and qq_id TEXT
  const bad = schemaGovernanceProblems({
    migrations: [
      mig('0094_bad_identity.sql', [
        'CREATE TABLE bad_qq_as_user (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL) STRICT;',
        'CREATE TABLE bad_user_no_ref (id TEXT PRIMARY KEY, user_id TEXT NOT NULL) STRICT;',
        'CREATE TABLE bad_user_wrong_ref (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES other(id)) STRICT;',
        'CREATE INDEX bad_user_wrong_ref_u ON bad_user_wrong_ref(user_id);',
        'CREATE TABLE bad_qq_text (id TEXT PRIMARY KEY, qq_id TEXT NOT NULL) STRICT;',
        'ALTER TABLE existing ADD COLUMN user_id INTEGER;',
        'ALTER TABLE existing ADD COLUMN user_id TEXT;',
        'ALTER TABLE existing ADD COLUMN qq_id TEXT;',
      ].join('\n')),
    ],
  });
  const joined = bad.join('\n');
  assert.equal(bad.length, 7);
  assert.match(joined, /bad_qq_as_user\.user_id: user_id INTEGER is forbidden.*qq_id INTEGER/);
  assert.match(joined, /bad_user_no_ref\.user_id: user_id TEXT must declare REFERENCES users\(id\)/);
  assert.match(joined, /bad_user_wrong_ref\.user_id: user_id TEXT must declare REFERENCES users\(id\)/);
  assert.match(joined, /bad_qq_text\.qq_id: qq_id must be INTEGER/);
  assert.match(joined, /existing\.user_id: user_id INTEGER is forbidden/);
  assert.match(joined, /existing\.user_id: user_id TEXT must declare REFERENCES users\(id\)/);
  assert.match(joined, /existing\.qq_id: qq_id must be INTEGER/);

  // >= 0094 accepts qq_id INTEGER and user_id TEXT REFERENCES users(id) (inline or table-level FK, indexed)
  const good = schemaGovernanceProblems({
    migrations: [
      mig('0094_good_identity.sql', [
        'CREATE TABLE good_inline (',
        '  id TEXT PRIMARY KEY,',
        '  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,',
        '  qq_id INTEGER',
        ') STRICT;',
        'CREATE INDEX good_inline_user ON good_inline(user_id);',
        'CREATE TABLE good_table_fk (',
        '  user_id TEXT NOT NULL,',
        '  day TEXT NOT NULL,',
        '  qq_id INTEGER NOT NULL,',
        '  PRIMARY KEY (user_id, day),',
        '  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE',
        ') STRICT;',
        'ALTER TABLE existing ADD COLUMN user_id TEXT REFERENCES users(id);',
        'CREATE INDEX existing_user_id ON existing(user_id) WHERE user_id IS NOT NULL;',
        'ALTER TABLE existing ADD COLUMN qq_id INTEGER;',
      ].join('\n')),
    ],
  });
  assert.deepEqual(good, []);
});

test('supports table rebuild RENAME TO for post-rename FK indexes and annotated legacy timestamp preservation', () => {
  const ok = schemaGovernanceProblems({
    migrations: [
      mig('0098_rebuild_ok.sql', [
        'CREATE TABLE legacy_grants_new (',
        '  id TEXT PRIMARY KEY,',
        '  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,',
        '  client_id TEXT NOT NULL REFERENCES clients(client_id) ON DELETE CASCADE,',
        '  -- schema-check-allow: preserve pre-0088 INTEGER created_at on table rebuild',
        '  created_at INTEGER NOT NULL,',
        '  UNIQUE(user_id, client_id)',
        ') STRICT;',
        'DROP TABLE legacy_grants;',
        'ALTER TABLE legacy_grants_new RENAME TO legacy_grants;',
        'CREATE INDEX legacy_grants_client ON legacy_grants(client_id);',
      ].join('\n')),
    ],
  });
  assert.deepEqual(ok, []);

  // Without schema-check-allow, even a rebuilt table rejects INTEGER created_at; without post-rename index, FK fails.
  const missingAllowAndIdx = schemaGovernanceProblems({
    migrations: [
      mig('0098_rebuild_bad.sql', [
        'CREATE TABLE legacy_grants_new (',
        '  id TEXT PRIMARY KEY,',
        '  client_id TEXT NOT NULL REFERENCES clients(client_id) ON DELETE CASCADE,',
        '  created_at INTEGER NOT NULL',
        ') STRICT;',
        'DROP TABLE legacy_grants;',
        'ALTER TABLE legacy_grants_new RENAME TO legacy_grants;',
      ].join('\n')),
    ],
  });
  assert.equal(missingAllowAndIdx.length, 2);
  assert.match(missingAllowAndIdx[0], /created_at must be TEXT/);
  assert.match(missingAllowAndIdx[1], /legacy_grants_new\(client_id\): foreign-key REFERENCES column must be indexed/);

  // Brand-new (non-rebuilt) tables can never bypass created_at TEXT even with schema-check-allow.
  const newTableBypassRejected = schemaGovernanceProblems({
    migrations: [
      mig('0098_new_table_bad.sql', [
        'CREATE TABLE brand_new (',
        '  id TEXT PRIMARY KEY,',
        '  -- schema-check-allow: should not bypass on brand new tables',
        '  created_at INTEGER NOT NULL',
        ') STRICT;',
      ].join('\n')),
    ],
  });
  assert.equal(newTableBypassRejected.length, 1);
  assert.match(newTableBypassRejected[0], /created_at must be TEXT/);
});

test('real gateway/migrations directory passes schema governance', () => {
  const dir = path.join(root, 'gateway', 'migrations');
  const migrations = fs.readdirSync(dir)
    .filter(n => n.endsWith('.sql'))
    .sort()
    .map(name => ({ name, sql: fs.readFileSync(path.join(dir, name), 'utf8') }));
  assert.deepEqual(schemaGovernanceProblems({ migrations }), []);
});
