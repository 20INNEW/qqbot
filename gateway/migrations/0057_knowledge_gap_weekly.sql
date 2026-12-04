-- #1201: the weekly knowledge-gap leaderboard, read-only, topics and counts only.
-- knowledge_gap_signals is the input the web and search sides write after redaction (#1200): one row per week,
-- channel and redacted phrase. text is already redacted (no nickname, long number, e-mail, URL) and at most 80
-- characters; n is how many times it happened; retrieved = 1 when the site did hold matching content (the answer
-- failed anyway), which marks a retrieval problem instead of missing content. The group channel is read straight
-- from group_agent_turns / group_messages by the job and never stored here.
-- knowledge_gap_weekly is the output: at most 20 rows per week, no original text, no ids. samples is a JSON array of
-- 2-3 redacted phrases. week is the Monday of the reported week (report calendar, Asia/Shanghai).
-- Schema only. Never edit an applied file. Additive: apply before deploying the Worker that reads or writes it (#1008).
CREATE TABLE knowledge_gap_signals (
  week TEXT NOT NULL CHECK(week GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  channel TEXT NOT NULL CHECK(channel IN ('search_zero', 'web_no_answer')),
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 80),
  n INTEGER NOT NULL CHECK(n >= 1),
  retrieved INTEGER NOT NULL DEFAULT 0 CHECK(retrieved IN (0, 1)),
  PRIMARY KEY (week, channel, text)
) STRICT;

CREATE TABLE knowledge_gap_weekly (
  week TEXT NOT NULL CHECK(week GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  rank INTEGER NOT NULL CHECK(rank BETWEEN 1 AND 20),
  topic TEXT NOT NULL CHECK(length(topic) BETWEEN 1 AND 60),
  kind TEXT NOT NULL CHECK(kind IN ('missing_content', 'retrieval')),
  count INTEGER NOT NULL CHECK(count >= 1),
  score REAL NOT NULL CHECK(score >= 0),
  samples TEXT NOT NULL,
  built_at TEXT NOT NULL,
  PRIMARY KEY (week, rank)
) STRICT;
