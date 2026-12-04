-- #334 第 6 项: state of the daily and weekly reports the group Worker builds for a cloud group (the staging report
-- Workflow calls it when REPORT_STEPS=cloud). Derived data only: window keys, report ids (sha256), statuses, reason
-- codes, the payload hash of what was sent and the QQ message id of the send receipt. No member QQ number, no email,
-- no message or report text: the report body is in R2 until review accepts it, then in 0013 public_reports.
-- Internal: no route reads these tables.
-- Schema only: no data, no PRAGMA, no transaction. Never edit an applied file.
-- Apply on qqbot-database-staging only. The production database waits for Joye.

-- One row per report window (daily-YYYY-MM-DD, weekly-FROM-TO). status: generating, no_group_context,
-- no_public_sources, no_recommendations, review_pending, failed. published = 1 once the report is in public_reports;
-- the origin's projection copy keeps those rows (src/dashboard/projection-copy.ts cloudReportIds).
CREATE TABLE cloud_report_runs (
  window_key TEXT PRIMARY KEY CHECK(window_key GLOB 'daily-*' OR window_key GLOB 'weekly-*'),
  kind TEXT NOT NULL CHECK(kind IN ('daily', 'weekly')),
  from_day TEXT NOT NULL,
  to_day TEXT NOT NULL,
  group_id INTEGER NOT NULL,
  -- The coverage cutoff of the first attempt; retries keep it, so the coverage id and its checkpoint stay the same.
  cutoff TEXT,
  report_id TEXT CHECK(report_id IS NULL OR (length(report_id) = 64 AND report_id GLOB '[0-9a-f]*')),
  status TEXT NOT NULL,
  reason TEXT,
  published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0, 1)),
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX cloud_report_runs_published ON cloud_report_runs(published, window_key);

-- The send ledger: a durable intent (sending) before the router's /act, then the receipt (sent with the message id),
-- failed when the router proved nothing reached QQ, unknown otherwise. Only failed may be claimed again; sent,
-- sending and unknown are never sent again.
CREATE TABLE cloud_report_deliveries (
  window_key TEXT NOT NULL,
  target TEXT NOT NULL CHECK(target IN ('qq')),
  report_id TEXT NOT NULL CHECK(length(report_id) = 64 AND report_id GLOB '[0-9a-f]*'),
  delivery_id TEXT NOT NULL,
  group_id INTEGER NOT NULL,
  payload_hash TEXT NOT NULL CHECK(length(payload_hash) = 64 AND payload_hash GLOB '[0-9a-f]*'),
  state TEXT NOT NULL CHECK(state IN ('sending', 'sent', 'failed', 'unknown')),
  attempts INTEGER NOT NULL,
  message_id TEXT,
  reason TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (window_key, target)
) STRICT;
