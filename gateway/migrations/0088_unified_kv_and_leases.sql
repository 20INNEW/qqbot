-- #1008 Step 1 (backwards-compatible): consolidate KV, singleton config, and job lease tables into kv_state & job_leases.
-- Existing tables stay intact in Step 1; all backfills use idempotent INSERT ... SELECT ... ON CONFLICT DO NOTHING.

CREATE TABLE kv_state (
  namespace TEXT NOT NULL CHECK(length(namespace) BETWEEN 1 AND 64),
  key TEXT NOT NULL CHECK(length(key) BETWEEN 1 AND 128),
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (namespace, key)
) STRICT;

CREATE TABLE job_leases (
  job_name TEXT PRIMARY KEY CHECK(length(job_name) BETWEEN 1 AND 80),
  owner TEXT NOT NULL CHECK(length(owner) BETWEEN 1 AND 128),
  lease_until INTEGER NOT NULL CHECK(lease_until >= 0),
  cursor TEXT,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX job_leases_until ON job_leases(lease_until);

-- KV tables -> kv_state

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'cloud_content', key, value, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM cloud_content_meta
WHERE key NOT IN ('knowledge_lease', 'entries_lease')
  AND length(key) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'cloud_workspace', key, value, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM cloud_workspace_meta
WHERE key != 'lease'
  AND length(key) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'dashboard_review', key, value, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM dashboard_review_meta
WHERE key != 'lease'
  AND length(key) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'topic_classify', key, value, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM topic_classify_meta
WHERE key != 'lease'
  AND length(key) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'topic_store', key, value, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM topic_store_meta
WHERE length(key) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'projection', key, value, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM projection_meta
WHERE length(key) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'distill', key, value, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM distill_state
WHERE length(key) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'group_prompt', key, value,
  COALESCE(NULLIF(updated_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM group_prompt_state
WHERE length(key) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'dashboard_pseudonym', key, CAST(value AS TEXT), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM dashboard_pseudonym_meta
WHERE length(key) BETWEEN 1 AND 128
ON CONFLICT(namespace, key) DO NOTHING;

-- Singleton tables -> JSON-serialized kv_state rows under key 'default'

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'admin_password', 'default',
  json_object('hash', hash, 'updated_at', updated_at),
  COALESCE(NULLIF(updated_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM admin_password
WHERE id = 1
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'model_settings', 'default',
  json_object(
    'primary_alias', primary_alias,
    'backup', CASE WHEN json_valid(backup) THEN json(backup) ELSE json('[]') END,
    'updated_at', updated_at,
    'updated_by', updated_by
  ),
  COALESCE(NULLIF(updated_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM model_settings
WHERE id = 1
ON CONFLICT(namespace, key) DO NOTHING;

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT 'group_delivery_alert', 'default',
  json_object('alerted_at', alerted_at),
  COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', alerted_at / 1000.0, 'unixepoch'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM group_agent_delivery_alert
WHERE id = 1
ON CONFLICT(namespace, key) DO NOTHING;

-- Job leases & cursors -> job_leases

INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at)
SELECT 'member_profile_web', 'member_profile_web',
  MAX(0, lease_until),
  cursor,
  COALESCE(NULLIF(updated_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM member_profile_web
WHERE id = 1
ON CONFLICT(job_name) DO NOTHING;

INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at)
SELECT
  CASE key WHEN 'knowledge_lease' THEN 'cloud_knowledge' ELSE 'cloud_entries' END,
  CASE
    WHEN instr(trim(value), ' ') > 0 AND length(trim(substr(trim(value), instr(trim(value), ' ') + 1))) >= 1
    THEN substr(trim(substr(trim(value), instr(trim(value), ' ') + 1)), 1, 128)
    ELSE 'legacy'
  END,
  MAX(0, COALESCE(CAST(round(unixepoch(CASE WHEN instr(trim(value), ' ') > 0 THEN substr(trim(value), 1, instr(trim(value), ' ') - 1) ELSE trim(value) END, 'subsec') * 1000) AS INTEGER), 0)),
  NULL,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM cloud_content_meta
WHERE key IN ('knowledge_lease', 'entries_lease')
ON CONFLICT(job_name) DO NOTHING;

INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at)
SELECT
  'cloud_workspace',
  CASE
    WHEN instr(trim(value), ' ') > 0 AND length(trim(substr(trim(value), instr(trim(value), ' ') + 1))) >= 1
    THEN substr(trim(substr(trim(value), instr(trim(value), ' ') + 1)), 1, 128)
    ELSE 'legacy'
  END,
  MAX(0, COALESCE(CAST(round(unixepoch(CASE WHEN instr(trim(value), ' ') > 0 THEN substr(trim(value), 1, instr(trim(value), ' ') - 1) ELSE trim(value) END, 'subsec') * 1000) AS INTEGER), 0)),
  NULL,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM cloud_workspace_meta
WHERE key = 'lease'
ON CONFLICT(job_name) DO NOTHING;

INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at)
SELECT
  'dashboard_review',
  CASE
    WHEN instr(trim(value), ' ') > 0 AND length(trim(substr(trim(value), instr(trim(value), ' ') + 1))) >= 1
    THEN substr(trim(substr(trim(value), instr(trim(value), ' ') + 1)), 1, 128)
    ELSE 'legacy'
  END,
  MAX(0, COALESCE(CAST(round(unixepoch(CASE WHEN instr(trim(value), ' ') > 0 THEN substr(trim(value), 1, instr(trim(value), ' ') - 1) ELSE trim(value) END, 'subsec') * 1000) AS INTEGER), 0)),
  NULL,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM dashboard_review_meta
WHERE key = 'lease'
ON CONFLICT(job_name) DO NOTHING;

INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at)
SELECT
  'topic_classify',
  CASE
    WHEN instr(trim(value), ' ') > 0 AND length(trim(substr(trim(value), instr(trim(value), ' ') + 1))) >= 1
    THEN substr(trim(substr(trim(value), instr(trim(value), ' ') + 1)), 1, 128)
    ELSE 'legacy'
  END,
  MAX(0, COALESCE(CAST(round(unixepoch(CASE WHEN instr(trim(value), ' ') > 0 THEN substr(trim(value), 1, instr(trim(value), ' ') - 1) ELSE trim(value) END, 'subsec') * 1000) AS INTEGER), 0)),
  NULL,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM topic_classify_meta
WHERE key = 'lease'
ON CONFLICT(job_name) DO NOTHING;
