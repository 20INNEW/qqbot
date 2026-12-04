-- #1772 Step 1 (backwards-compatible): consolidate 10 zero-rebuild 1:1 fragment/redundant tables into
-- their parent tables via ALTER TABLE ADD COLUMN + partial indexes + idempotent backfill.
-- Legacy tables stay untouched until Step 2 DROP so old and new code can overlap safely (#1008).
-- Note: knowledge_gap_status stays independent (2NF); public_sources requires no DDL (reads public_messages(id)).

-- 2. member_nicks -> dashboard_pseudonyms.nick
ALTER TABLE dashboard_pseudonyms ADD COLUMN nick TEXT;

UPDATE dashboard_pseudonyms
SET nick = (SELECT m.nick FROM member_nicks m WHERE m.label = '群友' || dashboard_pseudonyms.seq)
WHERE nick IS NULL
  AND EXISTS (SELECT 1 FROM member_nicks m WHERE m.label = '群友' || dashboard_pseudonyms.seq);

-- 3. user_visits -> users.last_visit_at
ALTER TABLE users ADD COLUMN last_visit_at TEXT;

UPDATE users
SET last_visit_at = (SELECT v.seen_at FROM user_visits v WHERE v.user_id = users.id)
WHERE last_visit_at IS NULL
  AND EXISTS (SELECT 1 FROM user_visits v WHERE v.user_id = users.id);

-- 4. bind_confirmations -> binding_codes(pending_qq_id, confirm_expires_at)
ALTER TABLE binding_codes ADD COLUMN pending_qq_id INTEGER CHECK(pending_qq_id IS NULL OR pending_qq_id > 0);
ALTER TABLE binding_codes ADD COLUMN confirm_expires_at TEXT;

CREATE UNIQUE INDEX binding_codes_pending_qq ON binding_codes(pending_qq_id) WHERE pending_qq_id IS NOT NULL;

UPDATE binding_codes
SET
  pending_qq_id = (SELECT c.qq_id FROM bind_confirmations c WHERE c.code_hash = binding_codes.code_hash),
  confirm_expires_at = (SELECT c.expires_at FROM bind_confirmations c WHERE c.code_hash = binding_codes.code_hash)
WHERE pending_qq_id IS NULL
  AND EXISTS (SELECT 1 FROM bind_confirmations c WHERE c.code_hash = binding_codes.code_hash)
  AND NOT EXISTS (
    SELECT 1 FROM binding_codes other
    WHERE other.pending_qq_id = (SELECT c.qq_id FROM bind_confirmations c WHERE c.code_hash = binding_codes.code_hash)
  );

-- 5. interview_review_leases -> interview_submissions(review_token, review_deadline)
ALTER TABLE interview_submissions ADD COLUMN review_token TEXT;
ALTER TABLE interview_submissions ADD COLUMN review_deadline INTEGER CHECK(review_deadline IS NULL OR review_deadline >= 0);

UPDATE interview_submissions
SET
  review_token = (SELECT l.token FROM interview_review_leases l WHERE l.id = interview_submissions.id),
  review_deadline = (SELECT l.deadline FROM interview_review_leases l WHERE l.id = interview_submissions.id)
WHERE state = 'pending'
  AND review_token IS NULL
  AND EXISTS (SELECT 1 FROM interview_review_leases l WHERE l.id = interview_submissions.id);

-- 6. entry_pending -> entries(pending_payload, pending_summary, pending_at)
ALTER TABLE entries ADD COLUMN pending_payload TEXT CHECK(pending_payload IS NULL OR json_valid(pending_payload));
ALTER TABLE entries ADD COLUMN pending_summary TEXT CHECK(pending_summary IS NULL OR length(pending_summary) BETWEEN 1 AND 200);
ALTER TABLE entries ADD COLUMN pending_at TEXT;

CREATE INDEX entries_pending_at ON entries(pending_at) WHERE pending_at IS NOT NULL;

UPDATE entries
SET
  pending_payload = (SELECT p.payload FROM entry_pending p WHERE p.entry_id = entries.id),
  pending_summary = (SELECT p.summary FROM entry_pending p WHERE p.entry_id = entries.id),
  pending_at = (SELECT p.at FROM entry_pending p WHERE p.entry_id = entries.id)
WHERE pending_at IS NULL
  AND EXISTS (SELECT 1 FROM entry_pending p WHERE p.entry_id = entries.id);

-- 7. entry_nominations -> entries(nomination_reason, nominated_at, nomination_decision, nomination_decided_at)
ALTER TABLE entries ADD COLUMN nomination_reason TEXT CHECK(nomination_reason IS NULL OR length(nomination_reason) BETWEEN 1 AND 60);
ALTER TABLE entries ADD COLUMN nominated_at TEXT;
ALTER TABLE entries ADD COLUMN nomination_decision TEXT CHECK(nomination_decision IS NULL OR length(nomination_decision) BETWEEN 1 AND 24);
ALTER TABLE entries ADD COLUMN nomination_decided_at TEXT;

CREATE INDEX entries_nominated_at ON entries(nominated_at) WHERE nominated_at IS NOT NULL;
CREATE INDEX entries_nominations_open ON entries(nominated_at) WHERE nominated_at IS NOT NULL AND nomination_decision IS NULL;

UPDATE entries
SET
  nomination_reason = (SELECT n.reason FROM entry_nominations n WHERE n.entry_id = entries.id),
  nominated_at = (SELECT n.nominated_at FROM entry_nominations n WHERE n.entry_id = entries.id),
  nomination_decision = (SELECT n.decision FROM entry_nominations n WHERE n.entry_id = entries.id),
  nomination_decided_at = (SELECT n.decided_at FROM entry_nominations n WHERE n.entry_id = entries.id)
WHERE nominated_at IS NULL
  AND EXISTS (SELECT 1 FROM entry_nominations n WHERE n.entry_id = entries.id);

-- 8. dashboard_knowledge_keys -> dashboard_knowledge_items.dedupe_key
ALTER TABLE dashboard_knowledge_items ADD COLUMN dedupe_key TEXT CHECK(dedupe_key IS NULL OR (length(dedupe_key) = 16 AND dedupe_key GLOB '[0-9a-f]*'));

CREATE UNIQUE INDEX dashboard_knowledge_items_dedupe_key ON dashboard_knowledge_items(dedupe_key) WHERE dedupe_key IS NOT NULL;

UPDATE dashboard_knowledge_items
SET dedupe_key = (SELECT k.dedupe_key FROM dashboard_knowledge_keys k WHERE k.item_id = dashboard_knowledge_items.id LIMIT 1)
WHERE dedupe_key IS NULL
  AND EXISTS (SELECT 1 FROM dashboard_knowledge_keys k WHERE k.item_id = dashboard_knowledge_items.id)
  AND NOT EXISTS (
    SELECT 1 FROM dashboard_knowledge_items other
    WHERE other.dedupe_key = (SELECT k.dedupe_key FROM dashboard_knowledge_keys k WHERE k.item_id = dashboard_knowledge_items.id LIMIT 1)
  );

-- 9. group_recent_images -> group_message_images
INSERT INTO group_message_images (group_id, message_id, file, user_id, at, epoch, r2_key, reason)
SELECT
  r.group_id,
  CASE
    WHEN json_type(r.files) = 'object' AND json_type(r.files, '$.message') = 'text'
      AND length(json_extract(r.files, '$.message')) BETWEEN 1 AND 21
    THEN json_extract(r.files, '$.message')
    ELSE 'n:' || r.at
  END,
  CAST(j.value AS TEXT),
  r.user_id,
  r.at,
  r.epoch,
  NULL,
  'migrated_recent'
FROM group_recent_images r,
  json_each(CASE WHEN json_type(r.files) = 'object' THEN json_extract(r.files, '$.files') ELSE r.files END) j
WHERE json_valid(r.files)
  AND j.type = 'text'
  AND length(CAST(j.value AS TEXT)) BETWEEN 1 AND 512
ON CONFLICT(group_id, message_id, file) DO NOTHING;

-- 10. cloud_report_deliveries -> cloud_report_runs(delivery_*)
ALTER TABLE cloud_report_runs ADD COLUMN delivery_report_id TEXT CHECK(delivery_report_id IS NULL OR (length(delivery_report_id) = 64 AND delivery_report_id GLOB '[0-9a-f]*'));
ALTER TABLE cloud_report_runs ADD COLUMN delivery_id TEXT;
ALTER TABLE cloud_report_runs ADD COLUMN delivery_payload_hash TEXT CHECK(delivery_payload_hash IS NULL OR (length(delivery_payload_hash) = 64 AND delivery_payload_hash GLOB '[0-9a-f]*'));
ALTER TABLE cloud_report_runs ADD COLUMN delivery_state TEXT CHECK(delivery_state IS NULL OR length(delivery_state) BETWEEN 1 AND 24);
ALTER TABLE cloud_report_runs ADD COLUMN delivery_attempts INTEGER NOT NULL DEFAULT 0 CHECK(delivery_attempts >= 0);
ALTER TABLE cloud_report_runs ADD COLUMN delivery_message_id TEXT;
ALTER TABLE cloud_report_runs ADD COLUMN delivery_reason TEXT;
ALTER TABLE cloud_report_runs ADD COLUMN delivery_updated_at TEXT;

CREATE INDEX cloud_report_runs_delivery_updated ON cloud_report_runs(delivery_updated_at) WHERE delivery_updated_at IS NOT NULL;

UPDATE cloud_report_runs
SET
  delivery_report_id = (SELECT d.report_id FROM cloud_report_deliveries d WHERE d.window_key = cloud_report_runs.window_key AND d.target = 'qq'),
  delivery_id = (SELECT d.delivery_id FROM cloud_report_deliveries d WHERE d.window_key = cloud_report_runs.window_key AND d.target = 'qq'),
  delivery_payload_hash = (SELECT d.payload_hash FROM cloud_report_deliveries d WHERE d.window_key = cloud_report_runs.window_key AND d.target = 'qq'),
  delivery_state = (SELECT d.state FROM cloud_report_deliveries d WHERE d.window_key = cloud_report_runs.window_key AND d.target = 'qq'),
  delivery_attempts = (SELECT d.attempts FROM cloud_report_deliveries d WHERE d.window_key = cloud_report_runs.window_key AND d.target = 'qq'),
  delivery_message_id = (SELECT d.message_id FROM cloud_report_deliveries d WHERE d.window_key = cloud_report_runs.window_key AND d.target = 'qq'),
  delivery_reason = (SELECT d.reason FROM cloud_report_deliveries d WHERE d.window_key = cloud_report_runs.window_key AND d.target = 'qq'),
  delivery_updated_at = (SELECT d.updated_at FROM cloud_report_deliveries d WHERE d.window_key = cloud_report_runs.window_key AND d.target = 'qq')
WHERE delivery_state IS NULL
  AND EXISTS (SELECT 1 FROM cloud_report_deliveries d WHERE d.window_key = cloud_report_runs.window_key AND d.target = 'qq');
