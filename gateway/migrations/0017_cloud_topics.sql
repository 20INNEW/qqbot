-- #334 第 5 项: automatic topic classification (#530) of the cloud groups' public Q&A, 群友讨论 and 精华, run by the
-- group Worker. The queue that was the origin's file data/dashboard/topics/classify-queue.json, and the model's
-- assignments of cloud content. Derived data only: public message ids and 精华 ids, folder ids, scores and tags the
-- model gave (publicRisk-checked). No QQ number, no email, no message text.
-- Internal: no route reads these tables. Applied assignments are also written to topic_assignments (0013), which the
-- public routes read.
-- Schema only: no data, no PRAGMA, no transaction. Never edit an applied file.
-- Apply on qqbot-database-staging only. The production database waits for Joye.

-- classify-queue.json `seen`: ids the classifier has observed. 'discussion' is a 群友讨论 (assigned as kind 'qa').
CREATE TABLE topic_classify_seen (
  kind TEXT NOT NULL CHECK(kind IN ('qa', 'knowledge', 'discussion')),
  content_id TEXT NOT NULL CHECK(length(content_id) BETWEEN 1 AND 64),
  PRIMARY KEY (kind, content_id)
) STRICT;

-- classify-queue.json `pending`: ids waiting for the model. An id leaves when it is assigned, no longer current, or
-- after its third invalid answer (classify.ts settleQueue).
CREATE TABLE topic_classify_pending (
  kind TEXT NOT NULL CHECK(kind IN ('qa', 'knowledge')),
  content_id TEXT NOT NULL CHECK(length(content_id) BETWEEN 1 AND 64),
  attempts INTEGER NOT NULL CHECK(attempts BETWEEN 0 AND 2),
  PRIMARY KEY (kind, content_id)
) STRICT;

-- The model's rows for cloud content, as topics.sqlite keeps them (status, score, tags, model). Never human rows:
-- a human correction is made on the origin and reaches topic_assignments by the projection copy.
CREATE TABLE cloud_topic_assignments (
  kind TEXT NOT NULL CHECK(kind IN ('qa', 'knowledge')),
  content_id TEXT NOT NULL CHECK(length(content_id) BETWEEN 1 AND 64),
  topic_id TEXT NOT NULL CHECK(length(topic_id) BETWEEN 1 AND 40),
  sub_id TEXT CHECK(sub_id IS NULL OR length(sub_id) BETWEEN 1 AND 40),
  tags TEXT NOT NULL CHECK(json_valid(tags) AND json_type(tags) = 'array'),
  status TEXT NOT NULL CHECK(status IN ('applied', 'pending')),
  model TEXT NOT NULL CHECK(length(model) BETWEEN 1 AND 80),
  confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 1),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, content_id)
) STRICT;
-- The origin's projection copy pages the applied rows (scripts/public-projection-d1.ts).
CREATE INDEX cloud_topic_assignments_status ON cloud_topic_assignments(status, kind, content_id);

-- seeded: the queue has its baseline (classify-queue.json `seeded`). owner: the cloud classifier has run, so the
-- origin's projection copy keeps its applied rows in topic_assignments. lease: "<expires ISO> <token>", one run at a time.
CREATE TABLE topic_classify_meta (
  key TEXT PRIMARY KEY CHECK(key IN ('seeded', 'owner', 'lease')),
  value TEXT NOT NULL
) STRICT;
