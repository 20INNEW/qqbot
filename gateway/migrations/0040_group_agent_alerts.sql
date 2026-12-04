-- #1019: per-group alert state for the group Worker. group_id is the group's own id and turn_id is the
-- message id; both stay in these tables. Webhook JSON and logs carry fixed text, a count and a reason
-- code only. Old code does not read these tables.
-- Schema only. Never edit an applied file.
CREATE TABLE group_agent_alert_state (
  group_id TEXT PRIMARY KEY CHECK(length(group_id) BETWEEN 1 AND 19),
  ingest_failures INTEGER NOT NULL DEFAULT 0 CHECK(ingest_failures >= 0),
  ingest_alerted_at INTEGER,
  mention_alerted_at INTEGER,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE group_agent_mention_watch (
  group_id TEXT NOT NULL CHECK(length(group_id) BETWEEN 1 AND 19),
  turn_id TEXT NOT NULL CHECK(length(turn_id) BETWEEN 1 AND 80),
  accepted_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, turn_id)
) STRICT;

-- The minute check lists due watches by accepted_at, then deletes one group by its primary key.
CREATE INDEX group_agent_mention_watch_due ON group_agent_mention_watch(accepted_at);
