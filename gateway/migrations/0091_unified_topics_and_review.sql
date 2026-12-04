-- #1008 Step 1 (backwards-compatible): consolidate topic classification queue + review overrides + review audit hash.
-- Legacy tables stay untouched until Step 2 so old and new code can overlap safely.

CREATE TABLE topic_classify_queue (
  kind TEXT NOT NULL CHECK(length(kind) BETWEEN 1 AND 24),
  content_id TEXT NOT NULL CHECK(length(content_id) BETWEEN 1 AND 64),
  status TEXT NOT NULL DEFAULT 'seen' CHECK(length(status) BETWEEN 1 AND 24),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, content_id)
) STRICT;

CREATE INDEX topic_classify_queue_status ON topic_classify_queue(status, kind);

INSERT INTO topic_classify_queue (kind, content_id, status, attempts, updated_at)
SELECT kind, content_id, 'pending', attempts, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM topic_classify_pending
WHERE 1
ON CONFLICT(kind, content_id) DO NOTHING;

INSERT INTO topic_classify_queue (kind, content_id, status, attempts, updated_at)
SELECT kind, content_id, 'seen', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM topic_classify_seen
WHERE 1
ON CONFLICT(kind, content_id) DO NOTHING;

-- Backfill cloud model assignments first, then any human assignments in topic_assignments not yet in topic_labels.
-- Rows whose topic_id does not exist in topic_nodes are skipped to satisfy the foreign key constraint.
INSERT INTO topic_labels (kind, content_id, topic_id, sub_id, tags, status, source, model, confidence, locked, updated_at)
SELECT
  c.kind,
  c.content_id,
  c.topic_id,
  CASE
    WHEN c.sub_id IS NOT NULL AND c.sub_id != c.topic_id
      AND EXISTS (SELECT 1 FROM topic_nodes s WHERE s.id = c.sub_id)
    THEN c.sub_id
    ELSE NULL
  END,
  CASE
    WHEN json_valid(c.tags) AND json_type(c.tags) = 'array' AND json_array_length(c.tags) <= 3
    THEN c.tags
    ELSE '[]'
  END,
  c.status,
  'model',
  c.model,
  c.confidence,
  0,
  c.updated_at
FROM cloud_topic_assignments c
WHERE EXISTS (SELECT 1 FROM topic_nodes n WHERE n.id = c.topic_id)
ON CONFLICT(kind, content_id) DO NOTHING;

INSERT INTO topic_labels (kind, content_id, topic_id, sub_id, tags, status, source, model, confidence, locked, updated_at)
SELECT
  a.kind,
  a.content_id,
  a.topic_id,
  CASE
    WHEN a.sub_id IS NOT NULL AND a.sub_id != a.topic_id
      AND EXISTS (SELECT 1 FROM topic_nodes s WHERE s.id = a.sub_id)
    THEN a.sub_id
    ELSE NULL
  END,
  '[]',
  'applied',
  'human',
  NULL,
  NULL,
  1,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM topic_assignments a
WHERE length(a.content_id) BETWEEN 1 AND 64
  AND EXISTS (SELECT 1 FROM topic_nodes n WHERE n.id = a.topic_id)
ON CONFLICT(kind, content_id) DO NOTHING;

CREATE INDEX topic_labels_updated ON topic_labels(updated_at);

CREATE TABLE review_overrides (
  kind TEXT NOT NULL CHECK(length(kind) BETWEEN 1 AND 24),
  id TEXT NOT NULL CHECK(length(id) BETWEEN 1 AND 64),
  approved INTEGER NOT NULL CHECK(approved IN (0, 1)),
  source TEXT NOT NULL DEFAULT 'override' CHECK(length(source) BETWEEN 1 AND 24),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, id)
) STRICT;

CREATE INDEX review_overrides_kind_approved ON review_overrides(kind, approved);

INSERT INTO review_overrides (kind, id, approved, source, updated_at)
SELECT kind, id, approved, 'override', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM dashboard_overrides
WHERE 1
ON CONFLICT(kind, id) DO NOTHING;

INSERT INTO review_overrides (kind, id, approved, source, updated_at)
SELECT kind, id, 1, 'approval', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM dashboard_approvals
WHERE 1
ON CONFLICT(kind, id) DO NOTHING;

ALTER TABLE review_audit ADD COLUMN line_hash TEXT;

CREATE UNIQUE INDEX review_audit_line_hash ON review_audit(line_hash) WHERE line_hash IS NOT NULL;

INSERT INTO review_audit (at, action, unit_id, detail, line_hash)
SELECT
  CASE WHEN json_type(d.record, '$.at') = 'text' THEN json_extract(d.record, '$.at') ELSE '' END,
  CASE
    WHEN json_type(d.record, '$.action') = 'text' THEN json_extract(d.record, '$.action')
    WHEN json_type(d.record, '$.event') = 'text' THEN json_extract(d.record, '$.event')
    WHEN json_type(d.record, '$.approved') = 'true' THEN 'approve'
    WHEN json_type(d.record, '$.approved') = 'false' THEN 'unapprove'
    ELSE ''
  END,
  CASE
    WHEN json_type(d.record, '$.unit_id') = 'text' THEN json_extract(d.record, '$.unit_id')
    WHEN json_type(d.record, '$.unitId') = 'text' THEN json_extract(d.record, '$.unitId')
    WHEN json_type(d.record, '$.kind') = 'text' AND json_type(d.record, '$.id') = 'text'
      THEN json_extract(d.record, '$.kind') || ':' || json_extract(d.record, '$.id')
    WHEN json_type(d.record, '$.id') = 'text' THEN json_extract(d.record, '$.id')
    ELSE ''
  END,
  CASE WHEN json_type(d.record, '$.detail') = 'text' THEN json_extract(d.record, '$.detail') ELSE d.record END,
  d.line_hash
FROM dashboard_review_audit d
WHERE NOT EXISTS (
  SELECT 1 FROM review_audit r
  WHERE r.line_hash = d.line_hash
    OR (
      r.line_hash IS NULL
      AND r.at = (CASE WHEN json_type(d.record, '$.at') = 'text' THEN json_extract(d.record, '$.at') ELSE '' END)
      AND r.action = (
        CASE
          WHEN json_type(d.record, '$.action') = 'text' THEN json_extract(d.record, '$.action')
          WHEN json_type(d.record, '$.event') = 'text' THEN json_extract(d.record, '$.event')
          WHEN json_type(d.record, '$.approved') = 'true' THEN 'approve'
          WHEN json_type(d.record, '$.approved') = 'false' THEN 'unapprove'
          ELSE ''
        END
      )
      AND r.unit_id = (
        CASE
          WHEN json_type(d.record, '$.unit_id') = 'text' THEN json_extract(d.record, '$.unit_id')
          WHEN json_type(d.record, '$.unitId') = 'text' THEN json_extract(d.record, '$.unitId')
          WHEN json_type(d.record, '$.kind') = 'text' AND json_type(d.record, '$.id') = 'text'
            THEN json_extract(d.record, '$.kind') || ':' || json_extract(d.record, '$.id')
          WHEN json_type(d.record, '$.id') = 'text' THEN json_extract(d.record, '$.id')
          ELSE ''
        END
      )
      AND r.detail = (CASE WHEN json_type(d.record, '$.detail') = 'text' THEN json_extract(d.record, '$.detail') ELSE d.record END)
    )
)
ORDER BY d.seq
ON CONFLICT(line_hash) WHERE line_hash IS NOT NULL DO NOTHING;
