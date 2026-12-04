-- Conversation memory, per-group state files, and the release-announcement ledger (#330, #366 step 5).
-- This issue reserves 0007. 0006 is unused. Local files keep their own schemas; the copy script maps columns.
-- test/conversation-state-d1.ts checks the indexes the reads use. Never edit an applied file: append the next number.
-- Schema only: no data, no PRAGMA, no transaction.

CREATE TABLE conversation_turns (
  scope TEXT NOT NULL,
  id TEXT NOT NULL,
  time TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 0,
  private_knowledge INTEGER NOT NULL DEFAULT 0 CHECK(private_knowledge IN (0, 1)),
  shadow_eligible INTEGER NOT NULL DEFAULT 0 CHECK(shadow_eligible IN (0, 1)),
  shadow_unsafe INTEGER NOT NULL DEFAULT 0 CHECK(shadow_unsafe IN (0, 1)),
  shadow_derived INTEGER NOT NULL DEFAULT 0 CHECK(shadow_derived IN (0, 1)),
  delivery TEXT CHECK(delivery IS NULL OR delivery = 'uncertain'),
  outcome TEXT,
  PRIMARY KEY(scope, id)
) STRICT;
CREATE INDEX conversation_turns_scope_epoch ON conversation_turns(scope, epoch, time, id);

CREATE TABLE conversation_epochs (
  chat TEXT PRIMARY KEY,
  epoch INTEGER NOT NULL
) STRICT;

CREATE TABLE conversation_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE conversation_claims (
  chat TEXT NOT NULL,
  message TEXT NOT NULL,
  time TEXT NOT NULL,
  PRIMARY KEY(chat, message)
) STRICT;

CREATE TABLE conversation_deliveries (
  scope TEXT NOT NULL,
  message TEXT NOT NULL,
  turn TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  time TEXT NOT NULL,
  body TEXT NOT NULL,
  state TEXT NOT NULL,
  acks TEXT NOT NULL DEFAULT '[]',
  outcome TEXT,
  retain_body INTEGER NOT NULL DEFAULT 0,
  commit_json TEXT NOT NULL DEFAULT '',
  projected TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(scope, message)
) STRICT;
CREATE INDEX conversation_deliveries_turn ON conversation_deliveries(scope, turn);

CREATE TABLE group_state_files (
  kind TEXT NOT NULL CHECK(kind IN ('group-models', 'entertainment-mode', 'group-knowledge', 'group-moderation')),
  path TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY(kind, path)
) STRICT;

CREATE TABLE release_ledger (
  key TEXT PRIMARY KEY,
  release_id TEXT NOT NULL,
  group_id INTEGER NOT NULL CHECK(group_id > 0),
  status TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  attempted_at TEXT NOT NULL,
  message_id TEXT,
  sent_at TEXT,
  body TEXT NOT NULL,
  UNIQUE(release_id, group_id)
) STRICT;
