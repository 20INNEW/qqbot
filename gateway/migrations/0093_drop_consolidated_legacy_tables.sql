-- Step 2 deferred cleanup (#1008, #1764): drop the 37 legacy tables consolidated in 0088-0092.
-- Incompatible migration: deploy Step 2 code (zero legacy-table reads) BEFORE applying 0093.

-- 0088 consolidated into kv_state / job_leases
DROP TABLE IF EXISTS cloud_content_meta;
DROP TABLE IF EXISTS cloud_workspace_meta;
DROP TABLE IF EXISTS dashboard_review_meta;
DROP TABLE IF EXISTS topic_classify_meta;
DROP TABLE IF EXISTS topic_store_meta;
DROP TABLE IF EXISTS projection_meta;
DROP TABLE IF EXISTS distill_state;
DROP TABLE IF EXISTS group_prompt_state;
DROP TABLE IF EXISTS dashboard_pseudonym_meta;
DROP TABLE IF EXISTS admin_password;
DROP TABLE IF EXISTS model_settings;
DROP TABLE IF EXISTS group_agent_delivery_alert;
DROP TABLE IF EXISTS member_profile_web;

-- 0089 consolidated into rate_counters
DROP TABLE IF EXISTS login_counters;
DROP TABLE IF EXISTS guest_counters;
DROP TABLE IF EXISTS web_agent_usage;
DROP TABLE IF EXISTS mcp_quota_daily;
DROP TABLE IF EXISTS mcp_quota_minute;
DROP TABLE IF EXISTS link_digest_search_hits;
DROP TABLE IF EXISTS discussion_rate_limits;
DROP TABLE IF EXISTS member_profile_calls;

-- 0090 consolidated into contributor_profiles / contributor_stats / kv_state
DROP TABLE IF EXISTS attributions;
DROP TABLE IF EXISTS level_display;
DROP TABLE IF EXISTS contributor_labels;
DROP TABLE IF EXISTS contributor_levels;
DROP TABLE IF EXISTS contributor_scores;
DROP TABLE IF EXISTS contributor_thresholds;

-- 0091 consolidated into topic_classify_queue / topic_labels / review_overrides / review_audit / topic_nodes / dashboard_pseudonyms
DROP TABLE IF EXISTS topic_folders;
DROP TABLE IF EXISTS topic_assignments;
DROP TABLE IF EXISTS cloud_topic_assignments;
DROP TABLE IF EXISTS topic_classify_seen;
DROP TABLE IF EXISTS topic_classify_pending;
DROP TABLE IF EXISTS pseudonyms;
DROP TABLE IF EXISTS dashboard_approvals;
DROP TABLE IF EXISTS dashboard_overrides;
DROP TABLE IF EXISTS dashboard_review_audit;

-- 0092 consolidated into projection_revisions
DROP TABLE IF EXISTS projection_revision;
