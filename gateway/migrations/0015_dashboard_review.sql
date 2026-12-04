-- #334: the pre-publication review state of cloud groups in D1. Same data the origin keeps in data/dashboard:
-- public-approvals.json, public-overrides.json, auto-review.json, review-audit.jsonl and knowledge/ (items.jsonl,
-- state.json). Derived data only: message ids, review verdicts, model reasons and knowledge summaries written from
-- desensitized text with pseudonym speakers. No QQ number, no email, no raw message text.
-- Internal: no public route reads these tables. The cloud review job (group Worker, CLOUD_REVIEW=on) turns them
-- into the 0013 public_* and review_* rows.
-- Schema only: no data, no PRAGMA, no transaction. Never edit an applied file.
-- Apply on qqbot-database-staging only. The production database waits for Joye.

-- Human approvals (public-approvals.json messageIds / knowledgeIds).
CREATE TABLE dashboard_approvals (
  kind TEXT NOT NULL CHECK(kind IN ('message', 'knowledge')),
  id TEXT NOT NULL CHECK(length(id) BETWEEN 1 AND 64),
  PRIMARY KEY (kind, id)
) STRICT;

-- Admin overrides (public-overrides.json, keys "<kind>:<id>"). approved = 0 hides the item whatever the model said.
CREATE TABLE dashboard_overrides (
  kind TEXT NOT NULL CHECK(kind IN ('message', 'knowledge', 'report')),
  id TEXT NOT NULL CHECK(length(id) BETWEEN 1 AND 64),
  approved INTEGER NOT NULL CHECK(approved IN (0, 1)),
  PRIMARY KEY (kind, id)
) STRICT;

-- Model review decisions (auto-review.json decisions), keyed by the unit hash: sha256 of policy + unit.
CREATE TABLE dashboard_review_decisions (
  hash TEXT PRIMARY KEY CHECK(length(hash) = 64 AND hash GLOB '[0-9a-f]*'),
  unit_id TEXT NOT NULL,
  policy TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('accept', 'reject', 'uncertain')),
  reason TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  at TEXT NOT NULL
) STRICT;

-- Units the model answered with an invalid schema (auto-review.json failures); quarantined after three single tries.
CREATE TABLE dashboard_review_failures (
  hash TEXT PRIMARY KEY CHECK(length(hash) = 64 AND hash GLOB '[0-9a-f]*'),
  unit_id TEXT NOT NULL,
  policy TEXT NOT NULL,
  invalid_attempts INTEGER NOT NULL CHECK(invalid_attempts >= 0),
  last_failed_at TEXT NOT NULL,
  quarantined_at TEXT
) STRICT;

-- review-audit.jsonl, one object per row in arrival order. line_hash = sha256 of the record JSON, so a copy that
-- runs twice adds nothing.
CREATE TABLE dashboard_review_audit (
  seq INTEGER PRIMARY KEY,
  line_hash TEXT NOT NULL UNIQUE CHECK(length(line_hash) = 64 AND line_hash GLOB '[0-9a-f]*'),
  record TEXT NOT NULL CHECK(json_valid(record) AND json_type(record) = 'object')
) STRICT;

-- Knowledge items before approval (knowledge/items.jsonl). source_refs: [{id, t, speaker}] with 群友N speakers.
CREATE TABLE dashboard_knowledge_items (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 64),
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('qa', 'discussion', 'reference')),
  topic TEXT NOT NULL,
  summary TEXT NOT NULL,
  confidence TEXT NOT NULL CHECK(confidence IN ('high', 'low')),
  source_refs TEXT NOT NULL CHECK(json_valid(source_refs) AND json_type(source_refs) = 'array')
) STRICT;
CREATE INDEX dashboard_knowledge_items_created ON dashboard_knowledge_items(created_at);

-- Which items cite which message: the review job finds the items of the messages it rebuilds by index.
CREATE TABLE dashboard_knowledge_sources (
  message_id TEXT NOT NULL CHECK(length(message_id) = 24 AND message_id GLOB '[0-9a-f]*'),
  item_id TEXT NOT NULL,
  PRIMARY KEY (message_id, item_id)
) STRICT;

-- owner: 'cloud' once the review job runs; the origin's projection copy then leaves the cloud-owned tables alone.
-- revision: changes whenever approvals, overrides or knowledge items change outside the job (copy, admin route).
-- review_state / knowledge_state: run state JSON (auto-review.json without decisions; knowledge/state.json).
-- projection: the job's last input fingerprint. lease: "<expires ISO> <token>", one run at a time.
CREATE TABLE dashboard_review_meta (
  key TEXT PRIMARY KEY CHECK(key IN ('owner', 'revision', 'review_state', 'knowledge_state', 'projection', 'lease')),
  value TEXT NOT NULL
) STRICT;
