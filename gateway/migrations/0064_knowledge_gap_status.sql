-- #1202 (parent #1059): what the admin 数据页「知识缺口」tab writes. The ranking itself is knowledge_gap_weekly (0057),
-- rebuilt by the weekly job (#1201) with DELETE + INSERT per week, so status cannot live in that table: it would be
-- wiped on every rebuild. One row per (week, topic) holds the maintainer's status and suggested fill; topic is the
-- stored (desensitized by the job) text of the weekly row. The page addresses a row by (week, rank) and the Worker
-- resolves the topic, so the page never has to send back text it may have redacted.
-- status_at is the ISO time of the last status change (NULL while the status is still the default).
-- Additive: apply before deploying the Worker that reads it. Schema only. Never edit an applied file.
CREATE TABLE knowledge_gap_status (
  week TEXT NOT NULL CHECK(week GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  topic TEXT NOT NULL CHECK(length(topic) BETWEEN 1 AND 60),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'filled', 'ignored')),
  suggestion TEXT NOT NULL DEFAULT '' CHECK(suggestion IN ('', 'essence', 'topic', 'faq')),
  status_at TEXT CHECK(status_at IS NULL OR length(status_at) BETWEEN 20 AND 40),
  PRIMARY KEY (week, topic)
) STRICT;
