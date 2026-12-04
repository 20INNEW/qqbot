-- #541: one row per web agent turn on the Worker, pointing at its full record in R2 (AGENT_LOG_BUCKET).
-- Filters for evals (day, status, model, tokens) run here; the text stays in R2. No user id, no IP, no text.
-- A row is written only after its R2 object, so every key here exists. 0015–0021 are held for in-flight PRs.
-- Schema only. Never edit an applied file.
CREATE TABLE web_agent_turns (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 8 AND 64),
  at TEXT NOT NULL,
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  status TEXT NOT NULL CHECK(status IN ('ok','aborted','failed','timeout')),
  viewer TEXT NOT NULL CHECK(viewer IN ('guest','account')),
  target TEXT NOT NULL CHECK(target IN ('guest','web','thread','qq')),
  model TEXT,
  input_tokens INTEGER NOT NULL CHECK(input_tokens >= 0),
  output_tokens INTEGER NOT NULL CHECK(output_tokens >= 0),
  tool_calls INTEGER NOT NULL CHECK(tool_calls >= 0),
  retrieved INTEGER NOT NULL CHECK(retrieved >= 0),
  ms INTEGER NOT NULL CHECK(ms >= 0),
  r2_key TEXT NOT NULL UNIQUE
) STRICT;
CREATE INDEX web_agent_turns_day ON web_agent_turns(day, status);
