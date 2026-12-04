-- #1008 Step 1 (backwards-compatible): consolidate windowed rate counters into rate_counters.
-- Existing counter tables stay intact in Step 1; all backfills use idempotent INSERT ... SELECT ... ON CONFLICT DO NOTHING.

CREATE TABLE rate_counters (
  namespace TEXT NOT NULL CHECK(length(namespace) BETWEEN 1 AND 48),
  subject TEXT NOT NULL CHECK(length(subject) BETWEEN 1 AND 160),
  window TEXT NOT NULL CHECK(length(window) BETWEEN 1 AND 32),
  count INTEGER NOT NULL DEFAULT 0 CHECK(count >= 0),
  meta TEXT,
  expires_at INTEGER NOT NULL CHECK(expires_at >= 0),
  PRIMARY KEY (namespace, subject, window)
) STRICT;

CREATE INDEX rate_counters_expires ON rate_counters(expires_at);
CREATE INDEX rate_counters_ns_window ON rate_counters(namespace, window);

INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at)
SELECT 'login:' || scope, key, day, MAX(0, count), NULL,
  MAX(0, COALESCE(CAST((julianday(day) - 2440587.5 + 3) * 86400000 AS INTEGER), 0))
FROM login_counters
WHERE length('login:' || scope) BETWEEN 1 AND 48
  AND length(key) BETWEEN 1 AND 160
  AND length(day) BETWEEN 1 AND 32
ON CONFLICT(namespace, subject, window) DO NOTHING;

INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at)
SELECT 'web_guest:' || scope, key, day, MAX(0, count), NULL,
  MAX(0, COALESCE(CAST((julianday(day) - 2440587.5 + 9) * 86400000 AS INTEGER), 0))
FROM guest_counters
WHERE length('web_guest:' || scope) BETWEEN 1 AND 48
  AND length(key) BETWEEN 1 AND 160
  AND length(day) BETWEEN 1 AND 32
ON CONFLICT(namespace, subject, window) DO NOTHING;

INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at)
SELECT 'web_agent', user_id, day, MAX(0, count), NULL,
  MAX(0, COALESCE(CAST((julianday(day) - 2440587.5 + 35) * 86400000 AS INTEGER), 0))
FROM web_agent_usage
WHERE length(user_id) BETWEEN 1 AND 160
  AND length(day) BETWEEN 1 AND 32
ON CONFLICT(namespace, subject, window) DO NOTHING;

INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at)
SELECT 'mcp_daily', client, day, MAX(0, calls), NULL,
  MAX(0, COALESCE(CAST((julianday(day) - 2440587.5 + 35) * 86400000 AS INTEGER), 0))
FROM mcp_quota_daily
WHERE length(client) BETWEEN 1 AND 160
  AND length(day) BETWEEN 1 AND 32
ON CONFLICT(namespace, subject, window) DO NOTHING;

INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at)
SELECT 'mcp_minute', client, CAST(minute AS TEXT), MAX(0, calls), NULL,
  MAX(0, (minute + 5) * 60000)
FROM mcp_quota_minute
WHERE length(client) BETWEEN 1 AND 160
ON CONFLICT(namespace, subject, window) DO NOTHING;

INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at)
SELECT 'link_digest_search', user_id, CAST(minute AS TEXT), MAX(0, n), NULL,
  MAX(0, (minute + 5) * 60000)
FROM link_digest_search_hits
WHERE length(user_id) BETWEEN 1 AND 160
ON CONFLICT(namespace, subject, window) DO NOTHING;

INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at)
SELECT 'discussion_daily', user_id, day, MAX(0, submissions), last_submission_id,
  MAX(0, COALESCE(CAST((julianday(day) - 2440587.5 + 3) * 86400000 AS INTEGER), 0))
FROM discussion_rate_limits
WHERE length(user_id) BETWEEN 1 AND 160
  AND length(day) BETWEEN 1 AND 32
ON CONFLICT(namespace, subject, window) DO NOTHING;

INSERT INTO rate_counters (namespace, subject, window, count, meta, expires_at)
SELECT 'member_profile_calls', group_id, day, MAX(0, calls), NULL,
  MAX(0, COALESCE(CAST((julianday(day) - 2440587.5 + 7) * 86400000 AS INTEGER), 0))
FROM member_profile_calls
WHERE length(group_id) BETWEEN 1 AND 160
  AND length(day) BETWEEN 1 AND 32
ON CONFLICT(namespace, subject, window) DO NOTHING;
