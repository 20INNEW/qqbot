-- #1283: the idea wall. A light, separate wall of "想搭一个 xx 的 agent" ideas. Not knowledge, not an MCP object.
-- One row per idea. status: 'pending' (待审, what every new idea starts as), 'published' (已展示) or 'withdrawn' (撤回); same three words as weekly_picks (0060).
-- Only an admin's publish/withdraw sets the last two; the public reader reads 'published' rows only. nick is a display name the admin typed ('' = shown as 群友):
-- no QQ id, group id, email or message link is stored here. Schema only. Never edit an applied file. Additive: apply before deploying the Worker that reads it (#1008).
CREATE TABLE idea_wall (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL CHECK(length(text) >= 1 AND length(text) <= 200),
  nick TEXT NOT NULL DEFAULT '' CHECK(length(nick) <= 20),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'published', 'withdrawn')),
  submitted_at TEXT NOT NULL CHECK(length(submitted_at) = 24 AND submitted_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*Z'),
  reviewed_at TEXT CHECK(reviewed_at IS NULL OR (length(reviewed_at) = 24 AND reviewed_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*Z'))
) STRICT;
CREATE INDEX idea_wall_status_time ON idea_wall(status, submitted_at DESC);
