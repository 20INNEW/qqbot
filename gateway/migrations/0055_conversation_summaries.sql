-- #1171: a cloud group's /compact summary. One row per
-- ended segment: scope is the conversation_epochs key (`group:<group>`), epoch the segment it summarizes; the turns of
-- the next segment (epoch + 1) carry it in their user message. Written by the group Worker
-- (src/group-agent/compaction.ts) before it advances the epoch.
-- Source range: the conversation_turns rows (first/last id and time) and group_messages rows (first/last id and time)
-- the summary was made from, and how many of each; NULL ids when there were none.
-- text is the summary itself and nothing else; model is the model that wrote it (catalog id, or `carried` when an
-- empty segment passed the previous summary on). tokens is the estimate of src/token-estimate.ts, not a bill.
-- Profiles (member_profile_*), conversation_turns and group_messages are never changed by a compaction.
-- Schema only. Never edit an applied file. Additive: apply before deploying the Worker that writes it (#1008).
CREATE TABLE conversation_summaries (
  scope TEXT NOT NULL CHECK(scope GLOB 'group:[1-9]*' AND scope NOT GLOB 'group:*[^0-9]*' AND length(scope) <= 25),
  epoch INTEGER NOT NULL CHECK(epoch >= 0),
  created_at TEXT NOT NULL CHECK(length(created_at) = 24 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*Z'),
  first_turn_id TEXT,
  last_turn_id TEXT,
  first_turn_at TEXT,
  last_turn_at TEXT,
  turns INTEGER NOT NULL DEFAULT 0 CHECK(turns >= 0),
  first_message_id TEXT,
  last_message_id TEXT,
  first_message_at TEXT,
  last_message_at TEXT,
  messages INTEGER NOT NULL DEFAULT 0 CHECK(messages >= 0),
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 4000),
  model TEXT NOT NULL CHECK(length(model) BETWEEN 1 AND 200),
  tokens INTEGER NOT NULL CHECK(tokens >= 0),
  PRIMARY KEY (scope, epoch)
) STRICT;
