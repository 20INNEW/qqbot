-- #1775 Decision 4A Step 2 & Final (Closes #1775, #1768):
-- Incompatible migration (contains DROP TABLE and table rebuild RENAME TO; follow #1008 deploy-code-first order):
-- 1. Drop legacy qa_codes and model_settings_audit (cut over in 0100 with 0 unmigrated delta verified).
-- 2. Safely rebuild dashboard_review_decisions to absorb dashboard_review_failures (nullable decision fields +
--    invalid_attempts/last_failed_at/quarantined_at + partial quarantine index), preserving 100% existing
--    decisions and failures, then drop dashboard_review_failures.

DROP TABLE IF EXISTS qa_codes;
DROP TABLE IF EXISTS model_settings_audit;

CREATE TABLE dashboard_review_decisions_new (
  hash TEXT PRIMARY KEY CHECK(length(hash) = 64 AND hash GLOB '[0-9a-f]*'),
  unit_id TEXT NOT NULL,
  policy TEXT NOT NULL,
  decision TEXT CHECK(decision IS NULL OR length(decision) BETWEEN 1 AND 24),
  reason TEXT,
  provider TEXT,
  model TEXT,
  at TEXT,
  invalid_attempts INTEGER NOT NULL DEFAULT 0 CHECK(invalid_attempts >= 0),
  last_failed_at TEXT,
  quarantined_at TEXT
) STRICT;

INSERT INTO dashboard_review_decisions_new (
  hash, unit_id, policy, decision, reason, provider, model, at,
  invalid_attempts, last_failed_at, quarantined_at
)
SELECT hash, unit_id, policy, decision, reason, provider, model, at, 0, NULL, NULL
FROM dashboard_review_decisions;

INSERT INTO dashboard_review_decisions_new (
  hash, unit_id, policy, decision, reason, provider, model, at,
  invalid_attempts, last_failed_at, quarantined_at
)
SELECT hash, unit_id, policy, NULL, NULL, NULL, NULL, NULL, invalid_attempts, last_failed_at, quarantined_at
FROM dashboard_review_failures
WHERE 1
ON CONFLICT(hash) DO UPDATE SET
  invalid_attempts = excluded.invalid_attempts,
  last_failed_at = excluded.last_failed_at,
  quarantined_at = excluded.quarantined_at;

DROP TABLE dashboard_review_decisions;
ALTER TABLE dashboard_review_decisions_new RENAME TO dashboard_review_decisions;

CREATE INDEX IF NOT EXISTS dashboard_review_decisions_quarantine
  ON dashboard_review_decisions(quarantined_at)
  WHERE quarantined_at IS NOT NULL;

DROP TABLE IF EXISTS dashboard_review_failures;
