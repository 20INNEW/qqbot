-- #334: the dashboard's pre-review message store in D1, for cloud groups. Same rows the origin keeps in
-- data/dashboard/messages/*.jsonl and data/dashboard/pseudonyms.json (src/dashboard/store.ts, pseudonym.ts).
-- Derived data only: desensitized text and pseudonym speakers. No QQ number, no email, no raw message text.
-- Raw group rows are session-log segment objects in R2 (#541), never rows here.
-- Internal: no route reads these tables, nothing in them is public. Only review copies rows into public_*.
-- Schema only: no data, no PRAGMA, no transaction. Never edit an applied file.
-- Apply on qqbot-database-staging only. The production database waits for Joye.

-- One row per message, id = sha256(t|role|userId|groupId|text)[:24] over the raw row (message-rules.ts).
-- Written with INSERT … ON CONFLICT DO NOTHING: a repeated ingest or copy never rewrites a row.
CREATE TABLE dashboard_messages (
  id TEXT PRIMARY KEY CHECK(length(id) = 24 AND id GLOB '[0-9a-f]*'),
  t TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user', 'bot')),
  speaker TEXT NOT NULL CHECK(speaker = 'bot' OR speaker GLOB '群友[1-9]*'),
  text TEXT NOT NULL,
  group_id INTEGER
) STRICT;
CREATE INDEX dashboard_messages_t ON dashboard_messages(t);

-- Pseudonym map: HMAC-SHA256(secret, QQ number)[:16] → 群友<seq>. The QQ number is not stored.
-- seq is UNIQUE, so two writers can never hand out the same 群友N; assignment is one INSERT … SELECT.
CREATE TABLE dashboard_pseudonyms (
  hash TEXT PRIMARY KEY CHECK(length(hash) = 16 AND hash GLOB '[0-9a-f]*'),
  seq INTEGER NOT NULL UNIQUE CHECK(seq >= 1)
) STRICT;

-- next_seq_floor: the origin's nextSeq at the last copy. New sequences start at or above it.
CREATE TABLE dashboard_pseudonym_meta (
  key TEXT PRIMARY KEY CHECK(key IN ('next_seq_floor')),
  value INTEGER NOT NULL CHECK(value >= 1)
) STRICT;
