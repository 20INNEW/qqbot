-- #541 / #704: one row per Melbourne day behind /api/stats. Raw session logs stay in R2 segment objects;
-- D1 holds these summaries and no message rows.
-- Rolled up on the origin from the dashboard's view of the session log: public groups only, speakers are
-- dashboard pseudonyms, topic samples are desensitized text. No QQ id, no group id, no private or web rows.
-- Written only as a whole-row upsert of a recomputed day (src/sessions/daily-stats-row.ts). Nothing deletes.
-- 0009 is the first free number on main (0012 and 0013 are taken). Schema only: no data, no PRAGMA, no
-- transaction. Never edit an applied file.

CREATE TABLE session_daily_stats (
  day TEXT PRIMARY KEY CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  user_count INTEGER NOT NULL CHECK(user_count >= 0),
  bot_count INTEGER NOT NULL CHECK(bot_count >= 0),
  min_t TEXT NOT NULL,
  max_t TEXT NOT NULL,
  -- Distinct user speakers of the day (pseudonyms). Active speakers over a range is a distinct count, so it
  -- cannot be summed from per-day numbers.
  speakers TEXT NOT NULL CHECK(json_valid(speakers) AND json_type(speakers) = 'array'),
  -- The day's topic clusters, at most 40: [{ "sample", "count", "tokens" }]. Merged across days at read time.
  topics TEXT NOT NULL CHECK(json_valid(topics) AND json_type(topics) = 'array'),
  -- sha256 of the day's sorted message ids: an unchanged day is not rewritten.
  source_sig TEXT NOT NULL CHECK(length(source_sig) = 64),
  rolled_at TEXT NOT NULL
) STRICT;
