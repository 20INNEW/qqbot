-- #961: one row per cloud group turn (src/group-agent/turn-log.ts), answered or not, like web_agent_turns (0024).
-- grp is the salted group label (gateway.ts groupLabel), never the group number; no QQ id and no text here.
-- The full trace is in SESSION_BUCKET under r2_key; r2_key is NULL when that write failed.
-- attempts, skipped and tools are JSON. Schema only. Never edit an applied file.
CREATE TABLE group_agent_turns (
  grp TEXT NOT NULL CHECK(length(grp) BETWEEN 1 AND 32),
  turn_id TEXT NOT NULL CHECK(length(turn_id) BETWEEN 1 AND 80),
  at TEXT NOT NULL,
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  status TEXT NOT NULL CHECK(status IN ('ok','refused','failed','timeout','aborted','dropped')),
  failure TEXT,
  stopped TEXT,
  document INTEGER NOT NULL CHECK(document IN (0,1)),
  provider TEXT,
  model TEXT,
  fallback INTEGER NOT NULL CHECK(fallback IN (0,1)),
  attempts TEXT NOT NULL,
  skipped TEXT NOT NULL,
  tools TEXT NOT NULL,
  tool_calls INTEGER NOT NULL CHECK(tool_calls >= 0),
  input_tokens INTEGER NOT NULL CHECK(input_tokens >= 0),
  output_tokens INTEGER NOT NULL CHECK(output_tokens >= 0),
  ms INTEGER NOT NULL CHECK(ms >= 0),
  delivery TEXT,
  r2_key TEXT UNIQUE,
  PRIMARY KEY (grp, turn_id)
) STRICT;
CREATE INDEX group_agent_turns_day ON group_agent_turns(day, status);
CREATE INDEX group_agent_turns_grp ON group_agent_turns(grp, day, status);
