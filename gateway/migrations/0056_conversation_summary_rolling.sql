-- #1171 step 2: a cloud group's automatic
-- compaction of near-term QA that no longer fits a member's memory window.
-- conversation_summaries.rolling = 1 marks the current segment's rolling summary: the row (group:<group>, E) of the
-- segment E that is still going on, rewritten by each automatic compaction (created_at is then the time of the latest
-- rewrite). It stands for everything the segment carried in plus the QA it covers. /compact turns it into the
-- segment's final row (rolling = 0) in place; rows written before this file are final.
-- conversation_summary_covers is one row per member and segment: that member's QA in conversation_turns at `epoch`
-- up to and including (through_at, through_id) is covered, i.e. no longer read into their memory window and never
-- sent to a summary call again. scope is the member's conversation_turns scope (`group:<group>:user:<user>`).
-- turns counts the covered rows (private-knowledge turns are covered but never summarized).
-- conversation_turns, group_messages and the profiles are never changed by a compaction.
-- Schema only. Never edit an applied file. Additive: apply before deploying the Worker that reads it (#1008).
ALTER TABLE conversation_summaries ADD COLUMN rolling INTEGER NOT NULL DEFAULT 0 CHECK(rolling IN (0, 1));

CREATE TABLE conversation_summary_covers (
  scope TEXT NOT NULL CHECK(scope GLOB 'group:[1-9]*:user:[1-9]*' AND length(scope) <= 50),
  epoch INTEGER NOT NULL CHECK(epoch >= 0),
  through_at TEXT NOT NULL CHECK(length(through_at) BETWEEN 1 AND 40),
  through_id TEXT NOT NULL CHECK(length(through_id) BETWEEN 1 AND 80),
  turns INTEGER NOT NULL CHECK(turns >= 0),
  updated_at TEXT NOT NULL CHECK(length(updated_at) = 24 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*Z'),
  PRIMARY KEY (scope, epoch)
) STRICT;
