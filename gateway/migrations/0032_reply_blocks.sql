-- #878: who the bot does not answer in cloud groups. One table for both lists, keyed by scope:
-- 'global' is the admin's manual reply blocklist (all groups; the bot syncs ~/.config/qqbot/reply-blocklist.json
-- with it both ways), 'group:<id>' is that refusal group's three-refusal state (count of confirmed 不予回答 answers,
-- blocked at 3; seeded from the bot's group-refusal state once, then written by the cloud group Worker).
-- A cleared row stays with blocked = 0, so a later seed never brings it back.
-- refusal_hits: one row per counted answer's question message, so a redelivered turn never counts twice.
-- Schema only. Never edit an applied file.
CREATE TABLE reply_blocks (
  scope TEXT NOT NULL CHECK(scope = 'global' OR scope GLOB 'group:[1-9]*'),
  user_id INTEGER NOT NULL CHECK(user_id > 0),
  count INTEGER NOT NULL DEFAULT 0 CHECK(count BETWEEN 0 AND 3),
  blocked INTEGER NOT NULL CHECK(blocked IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(scope, user_id)
) STRICT;
CREATE TABLE refusal_hits (
  group_id INTEGER NOT NULL CHECK(group_id > 0),
  message_id TEXT NOT NULL,
  user_id INTEGER NOT NULL CHECK(user_id > 0),
  at TEXT NOT NULL,
  PRIMARY KEY(group_id, message_id)
) STRICT;
