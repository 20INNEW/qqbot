-- #1771 Step 1 (backwards-compatible, #1008): consolidate 15 Wave-2 micro-tables into
-- kv_state / job_leases / rate_counters and eliminate cloud_batch_guard (0 new tables, no DROP TABLE).
-- All backfills use idempotent INSERT INTO ... SELECT ... ON CONFLICT(...) DO NOTHING.

CREATE INDEX IF NOT EXISTS rate_counters_expires_ttl
  ON rate_counters(expires_at) WHERE expires_at > 0;

-- 1. conversation_meta -> kv_state (namespace = 'conversation_meta')
INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'conversation_meta', key, value, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM conversation_meta
WHERE length(key) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

-- 2. conversation_epochs -> kv_state (namespace = 'conversation_epochs')
INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'conversation_epochs', chat, CAST(epoch AS TEXT), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM conversation_epochs
WHERE length(chat) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

-- 3. group_models -> kv_state (namespace = 'group_models')
INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'group_models', CAST(group_id AS TEXT), alias,
  COALESCE(NULLIF(switched_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM group_models
WHERE group_id > 0
ON CONFLICT(namespace, key) DO NOTHING;

-- 4. group_state_files -> kv_state (namespace = 'group_state:' || kind)
INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'group_state:' || kind, path, body, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM group_state_files
WHERE length('group_state:' || kind) BETWEEN 1 AND 64
  AND length(path) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

-- 5. group_agent_alert_state -> kv_state (namespace = 'group_alert_state')
INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'group_alert_state', group_id,
  json_object(
    'ingest_failures', ingest_failures,
    'ingest_alerted_at', ingest_alerted_at,
    'mention_alerted_at', mention_alerted_at,
    'updated_at', updated_at
  ),
  COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at / 1000.0, 'unixepoch'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM group_agent_alert_state
WHERE length(group_id) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

-- 6. group_agent_mention_watch -> kv_state (namespace = 'mention_watch', key = '<gid>:<tid>')
INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'mention_watch', group_id || ':' || turn_id, CAST(accepted_at AS TEXT),
  COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', accepted_at / 1000.0, 'unixepoch'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM group_agent_mention_watch
WHERE length(group_id || ':' || turn_id) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

-- 7. group_messages_backfill -> kv_state (namespace = 'group_messages_backfill')
INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'group_messages_backfill', CAST(group_id AS TEXT),
  json_object('through_day', through_day, 'live_day', live_day, 'complete', complete, 'copied', copied),
  COALESCE(NULLIF(updated_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM group_messages_backfill
WHERE group_id > 0
ON CONFLICT(namespace, key) DO NOTHING;

-- 8. session_daily_stats_seen -> kv_state (namespace = 'daily_stats_seen')
INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'daily_stats_seen', day, seal_sig, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM session_daily_stats_seen
WHERE length(day) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

-- 9. member_profile_marks -> kv_state (namespace = 'member_profile_marks')
INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'member_profile_marks', scope,
  json_object('after_time', after_time, 'after_id', after_id),
  COALESCE(NULLIF(updated_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM member_profile_marks
WHERE length(scope) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

-- 10. cloud_batch_guard: always empty by design; runtime callers now trigger kv_state CHECK rollback with empty namespace.

-- 11. content_announcement_ledger -> kv_state ('content_announcement'/'ledger') + job_leases ('content_announcement')
INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'content_announcement', 'ledger', body,
  COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at / 1000.0, 'unixepoch'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM content_announcement_ledger
WHERE id = 1 AND body IS NOT NULL
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at)
SELECT 'content_announcement',
  COALESCE(NULLIF(lease_owner, ''), 'legacy'),
  MAX(0, lease_until),
  NULL,
  COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at / 1000.0, 'unixepoch'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM content_announcement_ledger
WHERE id = 1 AND (lease_owner IS NOT NULL OR lease_until > 0)
ON CONFLICT(job_name) DO NOTHING;

-- 12. dream_persona -> kv_state ('dream_persona'/'active') + job_leases ('dream_persona')
INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'dream_persona', 'active',
  json_object(
    'mindset', mindset,
    'focus', focus,
    'voice_samples', voice_samples,
    'version', version,
    'last_day', last_day
  ),
  COALESCE(NULLIF(updated_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM dream_persona
WHERE id = 1
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at)
SELECT 'dream_persona',
  COALESCE(NULLIF(lease_owner, ''), 'legacy'),
  MAX(0, lease_until),
  NULL,
  COALESCE(NULLIF(updated_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM dream_persona
WHERE id = 1 AND (lease_owner IS NOT NULL OR lease_until > 0)
ON CONFLICT(job_name) DO NOTHING;

-- 13. member_profile_groups -> kv_state ('member_profile_group' = '0'/'1', 'member_profile_group_by' = updated_by) + job_leases ('member_profile_group:<gid>')
INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'member_profile_group', group_id, CASE WHEN enabled = 0 THEN '0' ELSE '1' END,
  COALESCE(NULLIF(updated_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM member_profile_groups
WHERE length(group_id) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'member_profile_group_by', group_id, updated_by,
  COALESCE(NULLIF(updated_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM member_profile_groups
WHERE updated_by IS NOT NULL AND length(group_id) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at)
SELECT 'member_profile_group:' || group_id,
  'member_profile_group',
  MAX(0, lease_until),
  cursor,
  COALESCE(NULLIF(updated_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM member_profile_groups
WHERE (cursor IS NOT NULL OR lease_until > 0)
  AND length('member_profile_group:' || group_id) BETWEEN 1 AND 80
ON CONFLICT(job_name) DO NOTHING;

-- 14. skill_download_daily -> rate_counters (namespace = 'skill_download', permanent expires_at = 0)
INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at)
SELECT 'skill_download', path, day, MAX(0, count), NULL, 0
FROM skill_download_daily
WHERE length(path) BETWEEN 1 AND 160
  AND length(day) BETWEEN 1 AND 32
ON CONFLICT(namespace, subject, window) DO NOTHING;

-- 15. link_digest_views -> rate_counters (namespace = 'link_digest_views', permanent expires_at = 0)
INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at)
SELECT 'link_digest_views', key, day, MAX(0, views), NULL, 0
FROM link_digest_views
WHERE length(key) BETWEEN 1 AND 160
  AND length(day) BETWEEN 1 AND 32
ON CONFLICT(namespace, subject, window) DO NOTHING;
