-- #1694: let knowledge_gap_signals.channel be 'web_partial_miss' (a delivered answer that covered
-- only part of the question). SQLite cannot ALTER a CHECK, so the table is rebuilt and every row is
-- copied unchanged. Old channel values still pass, so code that has not been deployed yet keeps writing.
-- Apply before the code that writes 'web_partial_miss': the old CHECK rejects the insert and the count is
-- dropped. The DROP and RENAME only exist to change the CHECK (same as 0043 / 0081). The release script
-- flags DROP and RENAME as incompatible; this file is still apply-first because the new CHECK is a
-- superset. group_partial_miss is not stored in this table (the weekly job reads it from group messages).
-- channels on knowledge_gap_weekly lists which channels fed the topic, so the admin tab can filter.
-- Default '' means a week built before this has no breakdown. Additive column, old writers leave it. Schema
-- only. Never edit an applied file.
CREATE TABLE knowledge_gap_signals_new (
  week TEXT NOT NULL CHECK(week GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  channel TEXT NOT NULL CHECK(channel IN ('search_zero', 'web_no_answer', 'web_partial_miss')),
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 80),
  n INTEGER NOT NULL CHECK(n >= 1),
  retrieved INTEGER NOT NULL DEFAULT 0 CHECK(retrieved IN (0, 1)),
  PRIMARY KEY (week, channel, text)
) STRICT;
INSERT INTO knowledge_gap_signals_new (week, channel, text, n, retrieved)
  SELECT week, channel, text, n, retrieved FROM knowledge_gap_signals;
DROP TABLE knowledge_gap_signals;
ALTER TABLE knowledge_gap_signals_new RENAME TO knowledge_gap_signals;

ALTER TABLE knowledge_gap_weekly ADD COLUMN channels TEXT NOT NULL DEFAULT '' CHECK(length(channels) <= 200);
