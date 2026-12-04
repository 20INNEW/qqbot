-- #1168: member profiles for web-only accounts, extracted from their web conversations (agent_thread_turns).
-- agent_thread_turns_time: the extraction finds which accounts have new turns since its cursor by time, without reading
-- every account; agent_thread_turns is an account table, so src/accounts/store.ts MIGRATIONS gets the same step
-- (test/account-d1-schema.ts). member_profile_web: the web lane's one row, the counterpart of member_profile_groups
-- (whose group_id CHECK only takes group numbers): cursor (turns older than this were all read) and the run's lease.
-- Additive only (one index, one table): apply before deploying the code that reads it.
-- Schema only. Never edit an applied file.
CREATE INDEX agent_thread_turns_time ON agent_thread_turns(at, user_id);

CREATE TABLE member_profile_web (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  cursor TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
) STRICT;
