import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// D1 migration checks for gateway/migrations/*.sql (#324, #335).
const DIR = 'gateway/migrations';
const files = fs.readdirSync(DIR).filter(f => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();

const ACCOUNT_TABLES = [
  'users', 'email_codes', 'user_sessions', 'qq_bindings', 'binding_codes', 'account_events',
  'group_membership', 'agent_threads',
  'agent_thread_turns', 'withdrawal_requests', 'support_reports',
  'support_attachments', 'account_days', 'crawler_daily', 'mail_subscriptions', 'mail_issues', 'mail_deliveries',
  'public_discussions', 'discussion_posts',
];

const ENTRY_TABLES = [
  'entries', 'entry_sources', 'entry_related', 'entry_revisions', 'distill_sources',
  'entries_fts',
];

const CONSOLIDATED_TABLES = [
  'kv_state', 'job_leases', 'rate_counters', 'contributor_profiles', 'contributor_stats',
  'topic_classify_queue', 'review_overrides', 'projection_revisions',
];

const DROPPED_LEGACY_TABLES = [
  'cloud_content_meta', 'cloud_workspace_meta', 'dashboard_review_meta', 'topic_classify_meta',
  'topic_store_meta', 'projection_meta', 'distill_state', 'group_prompt_state',
  'dashboard_pseudonym_meta', 'admin_password', 'model_settings', 'group_agent_delivery_alert',
  'member_profile_web', 'login_counters', 'guest_counters', 'web_agent_usage',
  'mcp_quota_daily', 'mcp_quota_minute', 'link_digest_search_hits', 'discussion_rate_limits',
  'member_profile_calls', 'attributions', 'level_display', 'contributor_labels',
  'contributor_levels', 'contributor_scores', 'contributor_thresholds', 'topic_folders',
  'topic_assignments', 'cloud_topic_assignments', 'topic_classify_seen', 'topic_classify_pending',
  'pseudonyms', 'dashboard_approvals', 'dashboard_overrides', 'dashboard_review_audit',
  'projection_revision',
  'operator_send_groups', 'operator_send_submissions', 'handoff_objects',
  'conversation_deliveries', 'session_daily_stats',
  'conversation_meta', 'conversation_epochs', 'group_models', 'group_state_files',
  'group_agent_alert_state', 'group_messages_backfill', 'session_daily_stats_seen',
  'member_profile_marks', 'cloud_batch_guard', 'group_agent_mention_watch',
  'content_announcement_ledger', 'dream_persona', 'member_profile_groups',
  'skill_download_daily', 'link_digest_views',
  'public_sources', 'member_nicks', 'user_visits', 'bind_confirmations',
  'interview_review_leases', 'entry_pending', 'entry_nominations',
  'dashboard_knowledge_keys', 'group_recent_images', 'cloud_report_deliveries',
  'web_agent_blocked', 'topic_label_events',
  'soa_audit', 'soa_registrations',
  'qa_codes', 'model_settings_audit', 'dashboard_review_failures',
];

test('D1 migration files: numbered from 0001 without gaps', () => {
  assert.ok(files.includes('0001_accounts.sql'));
  assert.ok(files.includes('0004_entries.sql'));
  const numbers = files.map(f => Number(f.slice(0, 4)));
  assert.equal(numbers[0], 1);
  const present = new Set(numbers);
  // Historical gaps and reserved slots in the shared D1 migration sequence. A file removes its own number.
  const reservedSpec = [
    ['0003_', 3], // #558
    ['0006_', 6], // #326
    ['0007_', 7], // #330
    ['0008_', 8], // #331
    ['0009_', 9],
    ['0010_', 10],
    ['0011_', 11],
    ['0015_', 15],
    ['0016_', 16],
    ['0017_', 17],
    ['0018_', 18],
    ['0019_', 19],
    ['0020_', 20],
    ['0021_', 21],
    ['0043_', 43],
    ['0045_', 45],
    ['0046_', 46],
    ['0048_', 48],
    ['0049_', 49],
    ['0052_', 52],
    ['0053_', 53],
    ['0054_', 54],
    ['0060_', 60],
    ['0061_', 61], // skipped: reserved earlier for #1200 (later 0066/0067)
    ['0062_', 62],
    ['0063_', 63],
    ['0065_', 65],
  ];
  const through = Math.max(numbers.at(-1)!, ...reservedSpec.map(([, n]) => Number(n)));
  const missing = [];
  for (let n = 1; n <= through; n++) if (!present.has(n)) missing.push(n);
  const reserved = reservedSpec.filter(([prefix]) => !files.some(f => f.startsWith(String(prefix)))).map(([, n]) => n);
  assert.deepEqual(missing, reserved);
});

test('D1 migrations apply cleanly and create all account and entry tables (#324, #335)', () => {
  const d1 = new DatabaseSync(':memory:');
  d1.exec('PRAGMA foreign_keys = ON');
  for (const f of files) d1.exec(fs.readFileSync(path.join(DIR, f), 'utf8'));
  const tables = new Set((d1.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(r => r.name));
  for (const t of ACCOUNT_TABLES) assert.ok(tables.has(t), `missing account table ${t}`);
  for (const t of ENTRY_TABLES) assert.ok(tables.has(t), `missing entry table ${t}`);
  for (const t of CONSOLIDATED_TABLES) assert.ok(tables.has(t), `missing consolidated table ${t}`);
  for (const t of DROPPED_LEGACY_TABLES) assert.ok(!tables.has(t), `dropped legacy table still exists ${t}`);
  d1.close();
});

// Zero-exemption shrink-only allowlist (#1773). All 9 legacy unindexed FKs were indexed
// in 0094_missing_fk_and_ttl_indexes.sql (#1769); keep this empty so any new unindexed FK fails CI.
const LEGACY_UNINDEXED_FKS = new Set<string>([]);

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

function partialIndexCoversFk(sql: string | null, fkCols: string[]): boolean {
  if (!sql) return false;
  const whereMatch = /\bWHERE\s+([\s\S]+)$/i.exec(sql.trim().replace(/;+$/, '').trim());
  if (!whereMatch) return true;
  if (fkCols.length !== 1) return false;
  const col = fkCols[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^(?:"${col}"|\`${col}\`|\\[${col}\\]|${col})\\s+IS\\s+NOT\\s+NULL$`, 'i');
  return re.test(whereMatch[1].trim());
}

/**
 * Inspects every table in `db` via PRAGMA foreign_key_list, PRAGMA table_info, and PRAGMA index_list
 * and returns `{ totalFks, unindexed }` where `unindexed` contains `<tableName>(<col1, col2>)` keys
 * for every foreign key not covered by a PK, leading PK column(s), UNIQUE constraint, or CREATE INDEX.
 */
function findUnindexedForeignKeys(db: DatabaseSync): { totalFks: number; unindexed: Set<string> } {
  const tables = (
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]
  ).map(r => r.name);

  let totalFks = 0;
  const unindexed = new Set<string>();

  for (const table of tables) {
    const fkRows = db.prepare(`PRAGMA foreign_key_list(${quoteIdent(table)})`).all() as {
      id: number;
      seq: number;
      table: string;
      from: string;
      to: string | null;
    }[];
    if (!fkRows.length) continue;

    const fkGroups = new Map<number, typeof fkRows>();
    for (const row of fkRows) {
      const list = fkGroups.get(row.id) ?? [];
      list.push(row);
      fkGroups.set(row.id, list);
    }

    // Collect covering column-prefix sequences:
    // 1. Explicit PRIMARY KEY from table_info (handles INTEGER PRIMARY KEY rowid aliases absent from index_list).
    const tableInfo = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as { name: string; pk: number }[];
    const pkCols = tableInfo.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name);
    const indexes: { cols: (string | null)[]; partial: number; sql: string | null }[] = [];
    if (pkCols.length) indexes.push({ cols: pkCols, partial: 0, sql: null });

    // 2. All indexes from index_list (PK autoindexes, UNIQUE autoindexes, and CREATE [UNIQUE] INDEX).
    const idxList = db.prepare(`PRAGMA index_list(${quoteIdent(table)})`).all() as {
      name: string;
      unique: number;
      origin: string;
      partial: number;
    }[];
    for (const idx of idxList) {
      const idxInfo = (
        db.prepare(`PRAGMA index_info(${quoteIdent(idx.name)})`).all() as { seqno: number; name: string | null }[]
      ).sort((a, b) => a.seqno - b.seqno);
      const sqlRow = idx.partial
        ? (db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?").get(idx.name) as { sql: string | null } | undefined)
        : undefined;
      indexes.push({ cols: idxInfo.map(c => c.name), partial: idx.partial, sql: sqlRow?.sql ?? null });
    }

    for (const list of fkGroups.values()) {
      totalFks++;
      list.sort((a, b) => a.seq - b.seq);
      const fkCols = list.map(r => r.from);
      const covered = indexes.some(idx => {
        if (fkCols.length > idx.cols.length) return false;
        const prefixMatches = fkCols.every(
          (col, i) => typeof idx.cols[i] === 'string' && idx.cols[i].toLowerCase() === col.toLowerCase(),
        );
        if (!prefixMatches) return false;
        return !idx.partial || partialIndexCoversFk(idx.sql, fkCols);
      });
      if (!covered) {
        unindexed.add(`${table}(${fkCols.join(', ')})`);
      }
    }
  }

  return { totalFks, unindexed };
}

test('D1 migrations: every foreign key is covered by an index (shrink-only allowlist for #1769, #1773)', () => {
  const d1 = new DatabaseSync(':memory:');
  d1.exec('PRAGMA foreign_keys = ON');
  for (const f of files) d1.exec(fs.readFileSync(path.join(DIR, f), 'utf8'));

  const { totalFks, unindexed } = findUnindexedForeignKeys(d1);
  d1.close();

  assert.ok(totalFks > 0, 'expected foreign keys across D1 migrations');

  const unexpected = [...unindexed].filter(fk => !LEGACY_UNINDEXED_FKS.has(fk)).sort();
  const stale = [...LEGACY_UNINDEXED_FKS].filter(fk => !unindexed.has(fk)).sort();

  assert.deepEqual(
    unexpected,
    [],
    `unindexed foreign key(s) found — add a covering index (PK, leading PK col, UNIQUE, or CREATE INDEX): ${unexpected.join(', ')}`,
  );
  assert.deepEqual(
    stale,
    [],
    `stale LEGACY_UNINDEXED_FKS entry/entries (already indexed or removed — delete from shrink-only allowlist): ${stale.join(', ')}`,
  );
});

test('FK coverage checker detects unindexed FKs and recognizes PK, leading PK, UNIQUE, CREATE INDEX, and IS NOT NULL partial indexes', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE parent (id TEXT PRIMARY KEY) STRICT;
    CREATE TABLE parent_int (id INTEGER PRIMARY KEY) STRICT;
    CREATE TABLE covered_pk (id TEXT PRIMARY KEY REFERENCES parent(id)) STRICT;
    CREATE TABLE covered_int_pk (id INTEGER PRIMARY KEY REFERENCES parent_int(id)) STRICT;
    CREATE TABLE covered_leading_pk (pid TEXT NOT NULL REFERENCES parent(id), seq INTEGER NOT NULL, PRIMARY KEY (pid, seq)) STRICT;
    CREATE TABLE covered_unique (id TEXT PRIMARY KEY, pid TEXT NOT NULL UNIQUE REFERENCES parent(id)) STRICT;
    CREATE TABLE covered_idx (id TEXT PRIMARY KEY, pid TEXT REFERENCES parent(id)) STRICT;
    CREATE INDEX covered_idx_pid ON covered_idx(pid) WHERE pid IS NOT NULL;
    CREATE TABLE uncovered_nonleading_pk (seq INTEGER NOT NULL, pid TEXT NOT NULL REFERENCES parent(id), PRIMARY KEY (seq, pid)) STRICT;
    CREATE TABLE uncovered_partial (id TEXT PRIMARY KEY, pid TEXT REFERENCES parent(id), active INTEGER NOT NULL) STRICT;
    CREATE INDEX uncovered_partial_pid ON uncovered_partial(pid) WHERE active = 1;
    CREATE TABLE uncovered_plain (id TEXT PRIMARY KEY, pid TEXT REFERENCES parent(id)) STRICT;
  `);
  const { totalFks, unindexed } = findUnindexedForeignKeys(db);
  db.close();

  assert.equal(totalFks, 8);
  assert.deepEqual([...unindexed].sort(), [
    'uncovered_nonleading_pk(pid)',
    'uncovered_partial(pid)',
    'uncovered_plain(pid)',
  ]);
});

test('D1 migration files hold schema only: no data, no pragmas, no transactions', () => {
  for (const f of files) {
    // A trigger is schema: its BEGIN … END is the trigger body, not a transaction, and its statements run on later writes (0014, #335).
    const sql = fs.readFileSync(path.join(DIR, f), 'utf8').replace(/--.*$/gm, '').replace(/\bCREATE TRIGGER\b[\s\S]*?\bEND;/gi, '');
    // #1084: rebuilding a table copies its rows (INSERT INTO … SELECT). That is schema, not seed data.
    const body = sql.replace(/\bINSERT\s+INTO\s+["'`]?\w+["'`]?(?:\s*\([^;]*\))?\s+SELECT\b[\s\S]*?;/gi, '');
    for (const banned of [/\bINSERT\b/i, /\bPRAGMA\b/i, /\bBEGIN\b/i, /\bCOMMIT\b/i]) assert.doesNotMatch(body, banned, `${f}: ${banned}`);
  }
});
