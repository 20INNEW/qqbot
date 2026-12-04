-- #1157 (parent #1054): member profiles, phase 1. One row per fact; never in a Durable Object.
-- scope is `group:<群>:user:<QQ>` (a person in one group) or `web:<账号>` (a web-only account). subject is the person
-- across groups (`qq:<QQ>`) or the web scope itself; group_id and account_id are the two halves, checked against scope.
-- A deleted fact keeps its row and sources with the text cleared, so the same turns never make it again.
-- origin user: the owner edited it; extraction never changes it. Responses never carry scope or subject (QQ number).
-- Additive only (tables and one index on conversation_turns): apply before deploying the code that reads it.
-- Schema only. Never edit an applied file.
CREATE TABLE member_profile_facts (
  id TEXT PRIMARY KEY CHECK(id GLOB 'pf_*' AND length(id) = 23),
  scope TEXT NOT NULL,
  subject TEXT NOT NULL,
  group_id TEXT,
  account_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK(category IN ('learning', 'goal', 'preference', 'status') OR (category GLOB 'level:?*' AND length(category) <= 30)),
  text TEXT NOT NULL CHECK(length(text) <= 120),
  sources TEXT NOT NULL CHECK(json_valid(sources) AND json_type(sources) = 'array'),
  confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 1),
  observed_at TEXT NOT NULL,
  event_at TEXT CHECK(event_at IS NULL OR event_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  origin TEXT NOT NULL CHECK(origin IN ('model', 'user')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expired_at TEXT,
  deleted_at TEXT,
  CHECK((deleted_at IS NULL AND length(text) >= 1) OR (deleted_at IS NOT NULL AND text = '')),
  CHECK(
    (group_id IS NOT NULL AND account_id IS NULL AND group_id NOT GLOB '*[^0-9]*' AND subject GLOB 'qq:[1-9]*'
      AND scope = 'group:' || group_id || ':user:' || substr(subject, 4))
    OR (group_id IS NULL AND account_id IS NOT NULL AND subject = scope AND scope = 'web:' || account_id)
  )
) STRICT;

-- Injection and extraction read one scope; web injection and the owner's page read one person.
CREATE INDEX member_profile_facts_scope ON member_profile_facts(scope, updated_at);
CREATE INDEX member_profile_facts_subject ON member_profile_facts(subject, updated_at);
-- Foreign key: deleting an account deletes its web facts through this index.
CREATE INDEX member_profile_facts_account ON member_profile_facts(account_id) WHERE account_id IS NOT NULL;

-- Extraction watermark per scope: the last conversation_turns row (time, id) already read.
CREATE TABLE member_profile_marks (
  scope TEXT PRIMARY KEY,
  after_time TEXT NOT NULL,
  after_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

-- Per-group switch, default on: no row is on (the main group by default, admins can turn a group off). cursor:
-- rows older than this were all read; lease_until: one run per group at a time.
CREATE TABLE member_profile_groups (
  group_id TEXT PRIMARY KEY CHECK(length(group_id) BETWEEN 5 AND 19 AND group_id NOT GLOB '*[^0-9]*'),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  cursor TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  updated_by TEXT
) STRICT;

-- Model calls per group and UTC day, for the daily cap. Older days are deleted per group on the next run.
CREATE TABLE member_profile_calls (
  group_id TEXT NOT NULL,
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  calls INTEGER NOT NULL DEFAULT 0 CHECK(calls >= 0),
  PRIMARY KEY (group_id, day)
) STRICT;

-- The extraction finds who has new QA rows in a group without reading the whole group: (time, scope) covers it.
CREATE INDEX conversation_turns_time ON conversation_turns(time, scope);
