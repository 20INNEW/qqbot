-- #1205: which turn a bot message in a cloud group belongs to, so a member's quoting reply 有用 / 没用 finds the answer.
-- The mark itself goes to answer_feedback (0058, shared with the web): source 'group', turn_id '<grp>:<turn>' (the salted
-- group label, the same `grp` as group_agent_turns 0033 and group_agent_traces 0038, plus the turn id, so it names the trace),
-- voter a per-group salted hash, no QQ or group number.
-- grp is the salted group label, never a group number. Schema only. Never edit an applied file. Additive: apply before deploying the Worker that writes it.
CREATE TABLE group_answer_messages (
  grp TEXT NOT NULL CHECK(length(grp) BETWEEN 1 AND 32),
  message_id TEXT NOT NULL CHECK(length(message_id) BETWEEN 1 AND 20),
  turn_id TEXT NOT NULL CHECK(length(turn_id) BETWEEN 1 AND 80),
  at TEXT NOT NULL,
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  PRIMARY KEY (grp, message_id)
) STRICT;
CREATE INDEX group_answer_messages_day ON group_answer_messages(day);
