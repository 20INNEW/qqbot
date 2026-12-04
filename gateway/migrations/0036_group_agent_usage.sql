-- #980: cloud group token usage per day, group label, provider and model, for the admin tool token_stats.
-- Written with each new group_agent_turns row (0033, src/group-agent/turn-log.ts), from every assistant reply's own
-- provider/model; a turn already in 0033 adds nothing again. grp is the same salted label, never the group number.
-- input_tokens is uncached input, as pi-ai reports it; the total is all four columns. Schema only. Never edit an applied file.
CREATE TABLE group_agent_usage (
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  grp TEXT NOT NULL CHECK(length(grp) BETWEEN 1 AND 32),
  provider TEXT NOT NULL CHECK(length(provider) BETWEEN 1 AND 80),
  model TEXT NOT NULL CHECK(length(model) BETWEEN 1 AND 160),
  input_tokens INTEGER NOT NULL CHECK(input_tokens >= 0),
  output_tokens INTEGER NOT NULL CHECK(output_tokens >= 0),
  cache_read_tokens INTEGER NOT NULL CHECK(cache_read_tokens >= 0),
  cache_write_tokens INTEGER NOT NULL CHECK(cache_write_tokens >= 0),
  PRIMARY KEY (day, grp, provider, model)
) STRICT;
