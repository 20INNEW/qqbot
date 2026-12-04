-- #1775 Decision 4A Step 1 (backwards-compatible): consolidate qa_codes into dashboard_messages.qa_code
-- and model_settings_audit into review_audit(domain, actor, detail).
-- Legacy tables (qa_codes, model_settings_audit) stay untouched until Step 2 DROP (0101) so old and
-- new code can overlap safely (#1008).

-- 1. qa_codes -> dashboard_messages.qa_code
-- Public routes read ONLY dashboard_messages(id, qa_code) and never text/speaker/group_id.
ALTER TABLE dashboard_messages ADD COLUMN qa_code TEXT CHECK(qa_code IS NULL OR (length(qa_code) BETWEEN 8 AND 23 AND qa_code GLOB '[0-9a-f]*'));

CREATE UNIQUE INDEX IF NOT EXISTS dashboard_messages_qa_code ON dashboard_messages(qa_code) WHERE qa_code IS NOT NULL;

UPDATE dashboard_messages
SET qa_code = (SELECT c.code FROM qa_codes c WHERE c.message_id = dashboard_messages.id)
WHERE qa_code IS NULL
  AND EXISTS (SELECT 1 FROM qa_codes c WHERE c.message_id = dashboard_messages.id)
  AND NOT EXISTS (
    SELECT 1 FROM dashboard_messages other
    WHERE other.qa_code = (SELECT c.code FROM qa_codes c WHERE c.message_id = dashboard_messages.id)
  );

-- 2. model_settings_audit -> review_audit(domain, actor, detail)
-- domain defaults to 'review' so existing review_audit writers stay compatible without schema breakage.
ALTER TABLE review_audit ADD COLUMN domain TEXT NOT NULL DEFAULT 'review' CHECK(length(domain) BETWEEN 1 AND 32);
ALTER TABLE review_audit ADD COLUMN actor TEXT;

CREATE INDEX IF NOT EXISTS review_audit_domain_seq ON review_audit(domain, seq);
CREATE INDEX IF NOT EXISTS review_audit_domain_at ON review_audit(domain, at);

INSERT INTO review_audit (at, action, unit_id, detail, line_hash, domain, actor)
SELECT
  m.at,
  CASE WHEN json_type(m.after, '$.group') = 'text' THEN 'group_model' ELSE 'default_model' END,
  CASE WHEN json_type(m.after, '$.group') = 'text' THEN 'group:' || json_extract(m.after, '$.group') ELSE 'default' END,
  json_object('before', json(m.before), 'after', json(m.after)),
  'model_settings_audit:' || m.id,
  'model_settings',
  m.actor
FROM model_settings_audit m
WHERE 1
ORDER BY m.id ASC
ON CONFLICT(line_hash) WHERE line_hash IS NOT NULL DO NOTHING;
