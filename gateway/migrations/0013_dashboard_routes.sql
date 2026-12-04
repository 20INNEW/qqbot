-- Reviewed public projection and the catalogs the Worker reads for #335 route groups.
-- Schema only. No rows. Apply on the staging database before turning a group on.
-- Do not apply this file to the production database until that step is confirmed.
-- The origin's entry statements cannot name these tables (they are not in the entry allowlist).
-- 0006 is the web-agent corpus, 0007 is conversation state, and 0008 is group files. 0012 is the operator channel. 0009 through 0011 stay unused.

CREATE TABLE public_messages (
  id TEXT PRIMARY KEY CHECK(length(id) = 24 AND id GLOB '[0-9a-f]*'),
  t TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user', 'bot')),
  speaker TEXT NOT NULL,
  text TEXT NOT NULL
) STRICT;
CREATE INDEX public_messages_t ON public_messages(t);

CREATE TABLE public_knowledge (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 64),
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('qa', 'discussion', 'reference')),
  topic TEXT NOT NULL,
  summary TEXT NOT NULL,
  confidence TEXT NOT NULL CHECK(confidence IN ('high', 'low')),
  source_ids TEXT NOT NULL CHECK(json_valid(source_ids) AND json_type(source_ids) = 'array')
) STRICT;
CREATE INDEX public_knowledge_created ON public_knowledge(created_at);

CREATE TABLE public_reports (
  id TEXT PRIMARY KEY CHECK(length(id) = 64 AND id GLOB '[0-9a-f]*'),
  kind TEXT NOT NULL CHECK(kind IN ('daily', 'weekly')),
  date TEXT NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_type(body) = 'object')
) STRICT;
CREATE INDEX public_reports_kind_date ON public_reports(kind, date);

-- A published entry is visible only when every source id is in this set.
CREATE TABLE public_sources (
  id TEXT PRIMARY KEY CHECK(length(id) = 24 AND id GLOB '[0-9a-f]*')
) STRICT;

CREATE TABLE topic_folders (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 40 AND id GLOB '[a-z0-9-]*'),
  name TEXT NOT NULL,
  intro TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL,
  steps TEXT NOT NULL CHECK(json_valid(steps) AND json_type(steps) = 'array'),
  step_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(step_ids) AND json_type(step_ids) = 'array')
) STRICT;
CREATE INDEX topic_folders_position ON topic_folders(position, id);

CREATE TABLE topic_assignments (
  kind TEXT NOT NULL CHECK(kind IN ('qa', 'knowledge')),
  content_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  sub_id TEXT,
  PRIMARY KEY (kind, content_id)
) STRICT;
CREATE INDEX topic_assignments_topic ON topic_assignments(topic_id);

CREATE TABLE public_turns (
  question_id TEXT PRIMARY KEY,
  answer_id TEXT NOT NULL,
  linked_by TEXT NOT NULL CHECK(linked_by IN ('recorded', 'legacy')),
  context_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(context_ids) AND json_type(context_ids) = 'array')
) STRICT;

CREATE TABLE qa_codes (
  message_id TEXT PRIMARY KEY CHECK(length(message_id) = 24 AND message_id GLOB '[0-9a-f]*'),
  code TEXT NOT NULL UNIQUE CHECK(length(code) BETWEEN 8 AND 23 AND code GLOB '[0-9a-f]*')
) STRICT;

CREATE TABLE projection_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

-- Token hash only. The cookie value is not stored.
CREATE TABLE admin_sessions (
  token_hash TEXT PRIMARY KEY CHECK(length(token_hash) = 64 AND token_hash GLOB '[0-9a-f]*'),
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX admin_sessions_expires ON admin_sessions(expires_at);

-- Already-redacted review rows. Approving one copies the whitelist into the public tables.
CREATE TABLE review_candidates (
  kind TEXT NOT NULL CHECK(kind IN ('message', 'knowledge')),
  id TEXT NOT NULL,
  payload TEXT NOT NULL CHECK(json_valid(payload) AND json_type(payload) = 'object'),
  approved INTEGER NOT NULL CHECK(approved IN (0, 1)),
  PRIMARY KEY (kind, id)
) STRICT;

CREATE TABLE review_audit (
  seq INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  action TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
) STRICT;

-- Hash to an internal label. No account identifier is stored.
CREATE TABLE pseudonyms (
  user_hash TEXT PRIMARY KEY CHECK(length(user_hash) = 64 AND user_hash GLOB '[0-9a-f]*'),
  label TEXT NOT NULL,
  seq INTEGER NOT NULL
) STRICT;
CREATE INDEX pseudonyms_seq ON pseudonyms(seq);

CREATE TABLE member_nicks (
  label TEXT PRIMARY KEY,
  nick TEXT NOT NULL
) STRICT;
