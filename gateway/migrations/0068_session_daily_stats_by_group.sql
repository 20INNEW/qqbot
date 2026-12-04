-- #1275 (refs #887): one summary row per group per Melbourne day. session_daily_stats (0009) has one row per day, so
-- when the group Worker (cloud groups) and the origin (local groups) both had data for the same day, the upsert's
-- "keep the larger row" guard dropped one side. Here the key is (day, grp) and /api/stats adds the rows of a day up.
-- grp is an opaque 16-hex key (sha256 of the group id, src/sessions/daily-stats-core.ts groupKey), never a group id.
-- '' is a row whose group is unknown (the origin's local dashboard day files in /api/stats without D1).
-- Additive: the old table is left in place and unread; its rows are not copied (they mix groups and cannot be split).
-- Apply before deploying the Worker and restarting the origin. Origin days older than
-- the live window come back with `scripts/sessions-daily-stats.ts write`; the Worker re-reads its whole window once
-- (the seen signatures changed). Schema only. Never edit an applied file.
CREATE TABLE session_daily_stats_by_group (
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  grp TEXT NOT NULL CHECK(grp = '' OR (length(grp) = 16 AND grp NOT GLOB '*[^0-9a-f]*')),
  user_count INTEGER NOT NULL CHECK(user_count >= 0),
  bot_count INTEGER NOT NULL CHECK(bot_count >= 0),
  min_t TEXT NOT NULL,
  max_t TEXT NOT NULL,
  speakers TEXT NOT NULL CHECK(json_valid(speakers) AND json_type(speakers) = 'array'),
  topics TEXT NOT NULL CHECK(json_valid(topics) AND json_type(topics) = 'array'),
  source_sig TEXT NOT NULL CHECK(length(source_sig) = 64),
  rolled_at TEXT NOT NULL,
  PRIMARY KEY (day, grp)
) STRICT;
