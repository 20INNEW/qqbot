-- #1204: 有用/没用 on an answer, one row per (source, turn, voter). The same table takes group feedback (#1205) and the
-- gap pool's reports (#1200); they do not get their own.
-- source is where the answer was given ('web' now). turn_id is that source's stable turn id (web: web_agent_turns.id, also the
-- account thread turn id). trace_id is the logged trace for the turn when there is one (web: the same id, only when its
-- web_agent_turns row exists); NULL otherwise.
-- voter is a keyed hash of the account or the guest key (never a user id, IP, QQ id, group id or nickname).
-- changes counts changes of vote: one is allowed, after that the vote is locked. reason is one of a fixed list, never text.
-- Schema only. Never edit an applied file. Additive: apply before deploying the Worker that writes it.
CREATE TABLE answer_feedback (
  source TEXT NOT NULL CHECK(source IN ('web','group')),
  turn_id TEXT NOT NULL CHECK(length(turn_id) BETWEEN 8 AND 80),
  voter TEXT NOT NULL CHECK(length(voter) BETWEEN 16 AND 80),
  viewer TEXT NOT NULL CHECK(viewer IN ('guest','account')),
  vote TEXT NOT NULL CHECK(vote IN ('up','down')),
  reason TEXT CHECK(reason IS NULL OR reason IN ('inaccurate','off_target','slow','other')),
  trace_id TEXT CHECK(trace_id IS NULL OR length(trace_id) BETWEEN 8 AND 80),
  changes INTEGER NOT NULL DEFAULT 0 CHECK(changes BETWEEN 0 AND 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (source, turn_id, voter),
  CHECK(vote = 'down' OR reason IS NULL)
) STRICT;
CREATE INDEX answer_feedback_day ON answer_feedback(vote, created_at);
