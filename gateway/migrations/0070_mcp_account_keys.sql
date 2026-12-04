-- #1296：账号 key，给 Cursor、Claude Code 这类能配 Authorization: Bearer 请求头的 MCP 客户端用。
-- 只存 key 的 SHA-256，原文只在生成那一次给本人看，丢了就吊销重建。key 是 32 字节随机数，不需要加盐。
-- 吊销写 revoked_at，行保留，网页上能看到「已吊销」；鉴权只认 revoked_at 为空的行，所以吊销立刻生效。
-- 账号删除时级联删除。last_used_at 精确到天，调用时最多写一次，不是每次调用都写。
CREATE TABLE mcp_account_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  prefix TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_on TEXT,
  revoked_at TEXT
) STRICT;

CREATE INDEX mcp_account_keys_user ON mcp_account_keys(user_id, created_at);
