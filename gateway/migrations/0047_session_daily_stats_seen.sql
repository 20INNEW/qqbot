-- #887: days the group Worker has already rolled from R2 cloud-groups/ into session_daily_stats.
-- seal_sig is a hash of each group's history-object sequence for that store day, not message text and not a
-- group id. An unchanged seal is not read again. The summary itself stays in session_daily_stats (0009).
-- A day with no eligible message can still be remembered here so the next run does not read it again; it does
-- not become a zero row in session_daily_stats. Schema only. Never edit an applied file.
-- Additive: apply before deploying the Worker that reads it.
CREATE TABLE session_daily_stats_seen (
  day TEXT PRIMARY KEY CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  seal_sig TEXT NOT NULL CHECK(length(seal_sig) = 64 AND seal_sig GLOB '[0-9a-f]*')
) STRICT;
