-- #1297：/mcp 的 OAuth 接入（MCP 授权规范：PKCE、动态客户端注册）。
-- 令牌和授权码只存 SHA-256，原文只在签发那一刻返回给客户端。一个账号对一个客户端只有一条授权（grant），
-- 吊销就是删掉这条授权，它名下的授权码和令牌随外键一起删除，下一次 /mcp 调用立刻 401。
-- 不存 IP、User-Agent、邮箱或 QQ 号；user_id 是网站账号的内部 id。

CREATE TABLE mcp_oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE mcp_oauth_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  client_id TEXT NOT NULL REFERENCES mcp_oauth_clients(client_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, client_id)
) STRICT;
CREATE INDEX mcp_oauth_grants_user ON mcp_oauth_grants(user_id, created_at);

CREATE TABLE mcp_oauth_codes (
  code_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES mcp_oauth_grants(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE mcp_oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('access', 'refresh')),
  grant_id TEXT NOT NULL REFERENCES mcp_oauth_grants(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX mcp_oauth_tokens_grant ON mcp_oauth_tokens(grant_id);
CREATE INDEX mcp_oauth_tokens_expiry ON mcp_oauth_tokens(expires_at);
