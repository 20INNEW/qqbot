-- Topic catalog the Worker writes when the admin-topics route group is on (#735).
-- Same columns and checks as the origin's topics.sqlite (src/topics/store.ts MIGRATIONS[0]). Tags are a JSON array.
-- topic_folders and topic_assignments (0013) stay the public view; the Worker rebuilds them from these
-- tables in the same batch as every write. The group Worker's model rows for cloud content stay in 0017
-- cloud_topic_assignments; the Worker reads them as labels until a row exists here. Needs 0013 and 0017.
-- Schema only: no data, no PRAGMA, no transaction. Apply on qqbot-database-staging; production waits for Joye.

CREATE TABLE topic_nodes (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 40 AND id NOT GLOB '*[^a-z0-9-]*'),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
  intro TEXT NOT NULL DEFAULT '' CHECK(length(intro) <= 900),
  parent_id TEXT REFERENCES topic_nodes(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL CHECK(position >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK(parent_id IS NULL OR parent_id != id)
) STRICT;
CREATE UNIQUE INDEX topic_nodes_sibling_position ON topic_nodes(coalesce(parent_id, ''), position);
CREATE INDEX topic_nodes_parent ON topic_nodes(parent_id);

-- One primary folder per Q&A or 精华, applied or pending. locked rows are human corrections.
CREATE TABLE topic_labels (
  kind TEXT NOT NULL CHECK(kind IN ('qa', 'knowledge')),
  content_id TEXT NOT NULL CHECK(length(content_id) BETWEEN 1 AND 64),
  topic_id TEXT NOT NULL REFERENCES topic_nodes(id) ON DELETE RESTRICT,
  sub_id TEXT REFERENCES topic_nodes(id) ON DELETE RESTRICT,
  tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags) AND json_type(tags) = 'array' AND json_array_length(tags) <= 3),
  status TEXT NOT NULL CHECK(status IN ('applied', 'pending')),
  source TEXT NOT NULL CHECK(source IN ('model', 'human')),
  model TEXT,
  confidence REAL CHECK(confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, content_id),
  CHECK(sub_id IS NULL OR sub_id != topic_id),
  CHECK((source = 'model') = (model IS NOT NULL)),
  CHECK(source != 'human' OR (locked = 1 AND status = 'applied' AND model IS NULL AND confidence IS NULL)),
  CHECK(source != 'model' OR (locked = 0 AND confidence IS NOT NULL))
) STRICT;
CREATE INDEX topic_labels_topic ON topic_labels(status, topic_id, kind);

CREATE TABLE topic_label_events (
  seq INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  content_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  sub_id TEXT,
  tags TEXT NOT NULL CHECK(json_valid(tags) AND json_type(tags) = 'array'),
  status TEXT NOT NULL,
  source TEXT NOT NULL,
  model TEXT,
  confidence REAL,
  at TEXT NOT NULL
) STRICT;

-- owner: the Worker wrote the catalog (its first admin-topics write). From then on the origin's projection copy and
-- sync (src/dashboard/projection-copy.ts topicStoreOwned) leave topic_folders and topic_assignments to the Worker.
-- Rolling back to the origin: DELETE FROM topic_store_meta.
CREATE TABLE topic_store_meta (
  key TEXT PRIMARY KEY CHECK(key IN ('owner')),
  value TEXT NOT NULL
) STRICT;
