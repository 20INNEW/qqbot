-- #1774（Refs #1768）：安全重建 mcp_oauth_grants，为 user_id 补齐 REFERENCES users(id) ON DELETE CASCADE 与外键索引。
-- 独立不兼容迁移（含 DROP TABLE / RENAME，按 #1008 先部署、后迁移，绝不与加法索引迁移混发）。
-- D1 迁移禁止 PRAGMA，直接 DROP TABLE mcp_oauth_grants 会在 PRAGMA foreign_keys = ON 下触发 mcp_oauth_tokens / mcp_oauth_codes
-- 的 ON DELETE CASCADE 静默清空生产所有活跃令牌。因此先用无外键的临时 STRICT 暂存表快照 tokens 与 codes，重建并重命名
-- mcp_oauth_grants（过滤掉 users 中已不存在的孤儿授权），再按存活的 grant_id 幂等回填并清理暂存表。

CREATE TABLE mcp_oauth_tokens_0098_backup (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

INSERT INTO mcp_oauth_tokens_0098_backup (token_hash, kind, grant_id, expires_at)
  SELECT token_hash, kind, grant_id, expires_at FROM mcp_oauth_tokens;

CREATE TABLE mcp_oauth_codes_0098_backup (
  code_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

INSERT INTO mcp_oauth_codes_0098_backup (code_hash, grant_id, redirect_uri, code_challenge, expires_at)
  SELECT code_hash, grant_id, redirect_uri, code_challenge, expires_at FROM mcp_oauth_codes;

CREATE TABLE mcp_oauth_grants_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES mcp_oauth_clients(client_id) ON DELETE CASCADE,
  -- schema-check-allow: preserve pre-0088 mcp_oauth_grants.created_at INTEGER epoch-seconds column on table rebuild
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, client_id)
) STRICT;

INSERT INTO mcp_oauth_grants_new (id, user_id, client_id, created_at)
  SELECT id, user_id, client_id, created_at
  FROM mcp_oauth_grants
  WHERE user_id IN (SELECT id FROM users)
    AND client_id IN (SELECT client_id FROM mcp_oauth_clients);

DROP TABLE mcp_oauth_grants;
ALTER TABLE mcp_oauth_grants_new RENAME TO mcp_oauth_grants;

CREATE INDEX IF NOT EXISTS mcp_oauth_grants_user ON mcp_oauth_grants(user_id, created_at);
CREATE INDEX IF NOT EXISTS mcp_oauth_grants_client ON mcp_oauth_grants(client_id);

INSERT INTO mcp_oauth_tokens (token_hash, kind, grant_id, expires_at)
  SELECT token_hash, kind, grant_id, expires_at
  FROM mcp_oauth_tokens_0098_backup
  WHERE grant_id IN (SELECT id FROM mcp_oauth_grants)
  ON CONFLICT(token_hash) DO NOTHING;

INSERT INTO mcp_oauth_codes (code_hash, grant_id, redirect_uri, code_challenge, expires_at)
  SELECT code_hash, grant_id, redirect_uri, code_challenge, expires_at
  FROM mcp_oauth_codes_0098_backup
  WHERE grant_id IN (SELECT id FROM mcp_oauth_grants)
  ON CONFLICT(code_hash) DO NOTHING;

DELETE FROM mcp_oauth_tokens WHERE grant_id NOT IN (SELECT id FROM mcp_oauth_grants);
DELETE FROM mcp_oauth_codes WHERE grant_id NOT IN (SELECT id FROM mcp_oauth_grants);

DROP TABLE mcp_oauth_tokens_0098_backup;
DROP TABLE mcp_oauth_codes_0098_backup;
