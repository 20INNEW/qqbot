-- Wave 2 Step 2 deferred cleanup (#1008, #1771, #1772, #1775, Refs #1768):
-- Drop 29 consolidated, write-only, and archived tables (126 -> 97 migrated tables).
-- Incompatible migration: deploy code (zero legacy-table references) BEFORE applying 0099.
-- FK child-before-parent order: child table soa_audit is dropped before parent soa_registrations.

-- #1771 (15): consolidated into kv_state / job_leases / rate_counters in 0095
DROP TABLE IF EXISTS conversation_meta;
DROP TABLE IF EXISTS conversation_epochs;
DROP TABLE IF EXISTS group_models;
DROP TABLE IF EXISTS group_state_files;
DROP TABLE IF EXISTS group_agent_alert_state;
DROP TABLE IF EXISTS group_messages_backfill;
DROP TABLE IF EXISTS session_daily_stats_seen;
DROP TABLE IF EXISTS member_profile_marks;
DROP TABLE IF EXISTS cloud_batch_guard;
DROP TABLE IF EXISTS group_agent_mention_watch;
DROP TABLE IF EXISTS content_announcement_ledger;
DROP TABLE IF EXISTS dream_persona;
DROP TABLE IF EXISTS member_profile_groups;
DROP TABLE IF EXISTS skill_download_daily;
DROP TABLE IF EXISTS link_digest_views;

-- #1772 (10): consolidated into existing parent tables in 0096
DROP TABLE IF EXISTS public_sources;
DROP TABLE IF EXISTS member_nicks;
DROP TABLE IF EXISTS user_visits;
DROP TABLE IF EXISTS bind_confirmations;
DROP TABLE IF EXISTS interview_review_leases;
DROP TABLE IF EXISTS entry_pending;
DROP TABLE IF EXISTS entry_nominations;
DROP TABLE IF EXISTS dashboard_knowledge_keys;
DROP TABLE IF EXISTS group_recent_images;
DROP TABLE IF EXISTS cloud_report_deliveries;

-- #1775 Decision 1A (2): write-only tables stopped in Step 1
DROP TABLE IF EXISTS web_agent_blocked;
DROP TABLE IF EXISTS topic_label_events;

-- #1775 Decision 3A (2): retired SOA tables archived to private R2 (child before parent)
DROP TABLE IF EXISTS soa_audit;
DROP TABLE IF EXISTS soa_registrations;
