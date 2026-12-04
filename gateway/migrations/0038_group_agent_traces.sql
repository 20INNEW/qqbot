-- #990: the full trace of each cloud group turn (src/group-agent/turn-log.ts), in place of the SESSION_BUCKET
-- objects of #961. One row per group_agent_turns row (0033), same key (grp, turn_id). A table of its own so listing
-- turns and token_stats never read this column, and so it can be kept for 30 days while 0033 keeps 180.
-- trace is the turn's JSON, what the model saw: it can hold nicknames and QQ numbers from the recent chat lines.
-- bytes is its UTF-8 size, at most 512 KB; truncated = 1 when long texts were cut to fit. Old rows are deleted by
-- day (group_agent_traces_day). Schema only. Never edit an applied file.
CREATE TABLE group_agent_traces (
  grp TEXT NOT NULL CHECK(length(grp) BETWEEN 1 AND 32),
  turn_id TEXT NOT NULL CHECK(length(turn_id) BETWEEN 1 AND 80),
  at TEXT NOT NULL,
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  bytes INTEGER NOT NULL CHECK(bytes BETWEEN 2 AND 524288),
  truncated INTEGER NOT NULL CHECK(truncated IN (0,1)),
  trace TEXT NOT NULL CHECK(json_valid(trace)),
  PRIMARY KEY (grp, turn_id)
) STRICT;
CREATE INDEX group_agent_traces_day ON group_agent_traces(day);
