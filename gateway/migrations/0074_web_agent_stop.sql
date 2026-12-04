-- #1331: stopping a web agent turn for real. Schema only: no data, no PRAGMA, no transaction.
-- web_agent_locks now names the turn it holds (turn_id, started_at), so POST /api/agent/stop can release the
-- lock and record the turn as aborted even when the Worker request that ran it is already gone.
-- Additive: code from before this migration ignores both columns. Never edit an applied file.
ALTER TABLE web_agent_locks ADD COLUMN turn_id TEXT;
ALTER TABLE web_agent_locks ADD COLUMN started_at TEXT;

-- One counter per day and viewer kind: how often a question was refused because the previous one was still being
-- answered. No user id, no IP, no text.
CREATE TABLE IF NOT EXISTS web_agent_blocked (
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  viewer TEXT NOT NULL CHECK(viewer IN ('guest','account')),
  count INTEGER NOT NULL CHECK(count > 0),
  PRIMARY KEY (day, viewer)
) STRICT;
