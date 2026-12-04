-- #1154 (step 1 of moving every session into D1): one row per
-- cloud group message or delivered bot answer, the same rows /ingest puts into R2 cloud-groups/<group>/ (raw text,
-- real QQ ids and nicknames). Written next to R2 by the group Worker (src/group-agent/group-messages.ts) and backfilled
-- from the existing R2 rows (src/group-agent/messages-backfill.ts, 0051). R2 stays the record until the readers move.
-- id is the dashboard message id (src/dashboard/message-rules.ts messageIdAsync, sha256 of t|role|userId|groupId|text),
-- so a re-ingest or a second backfill of the same row is one row. seq is the stable rowid the FTS rows point at.
-- at is the row time (UTC ISO, toISOString); day is its store day (Australia/Melbourne, the R2 key day).
-- user_id: the speaker on user rows, the asker the answer was for on bot rows (the bot's SessionEntry). turn_id: the QQ
-- message id (user rows) or the turn (bot rows, turnId or commitTurn). reply_to: JSON array of quoted message ids, or
-- the question's message id on bot rows. images: image segments of the message, on its image row.
-- private_knowledge / audit_only / jev: the predicates every R2 reader applies (privateKnowledge, auditOnlyRow,
-- jevDerived). Flagged rows are kept for audit but never enter group_messages_fts and are never read by history_search.
-- epoch: the group's conversation_epochs value (0007) when the row was ingested; NULL on backfilled rows (unknown).
-- Schema only. Never edit an applied file. Additive: apply before deploying the Worker that writes it (#1008).
CREATE TABLE group_messages (
  seq INTEGER PRIMARY KEY,
  group_id INTEGER NOT NULL CHECK(group_id > 0),
  id TEXT NOT NULL CHECK(length(id) = 24 AND id NOT GLOB '*[^0-9a-f]*'),
  at TEXT NOT NULL CHECK(length(at) = 24 AND at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*Z'),
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  role TEXT NOT NULL CHECK(role IN ('user', 'bot')),
  user_id INTEGER NOT NULL CHECK(user_id > 0),
  nick TEXT CHECK(nick IS NULL OR length(nick) <= 200),
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 20000),
  truncated INTEGER NOT NULL DEFAULT 0 CHECK(truncated IN (0, 1)),
  turn_id TEXT CHECK(turn_id IS NULL OR length(turn_id) BETWEEN 1 AND 150),
  reply_to TEXT CHECK(reply_to IS NULL OR length(reply_to) <= 200),
  images INTEGER NOT NULL DEFAULT 0 CHECK(images >= 0),
  private_knowledge INTEGER NOT NULL DEFAULT 0 CHECK(private_knowledge IN (0, 1)),
  audit_only INTEGER NOT NULL DEFAULT 0 CHECK(audit_only IN (0, 1)),
  jev INTEGER NOT NULL DEFAULT 0 CHECK(jev IN (0, 1)),
  epoch INTEGER CHECK(epoch IS NULL OR epoch >= 0),
  source TEXT NOT NULL CHECK(source IN ('ingest', 'backfill')),
  ingested_at TEXT NOT NULL,
  UNIQUE (group_id, id)
) STRICT;
-- The group's rows by time: history_search's window and context lines, recentGroupMessages, the first cloud row.
CREATE INDEX group_messages_at ON group_messages(group_id, at);

-- Trigram index (same tokenizer as entries_fts, public_qa_fts and group_file_fts): Chinese substring search without a
-- word segmenter; MATCH needs at least three characters. rowid is group_messages.seq. Only unflagged rows are indexed,
-- by the triggers below; the search joins group_messages and checks the flags again.
CREATE VIRTUAL TABLE group_messages_fts USING fts5(text, tokenize='trigram');
CREATE TRIGGER group_messages_fts_i AFTER INSERT ON group_messages WHEN new.private_knowledge = 0 AND new.audit_only = 0 AND new.jev = 0 BEGIN INSERT INTO group_messages_fts(rowid, text) VALUES (new.seq, new.text); END;
CREATE TRIGGER group_messages_fts_d AFTER DELETE ON group_messages BEGIN DELETE FROM group_messages_fts WHERE rowid = old.seq; END;
CREATE TRIGGER group_messages_fts_u AFTER UPDATE OF text, private_knowledge, audit_only, jev ON group_messages BEGIN DELETE FROM group_messages_fts WHERE rowid = old.seq; INSERT INTO group_messages_fts(rowid, text) SELECT new.seq, new.text WHERE new.private_knowledge = 0 AND new.audit_only = 0 AND new.jev = 0; END;
