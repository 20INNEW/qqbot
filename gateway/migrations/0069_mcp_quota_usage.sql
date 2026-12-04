-- #1186：/mcp 的日额度和用量（契约见 https://github.com/Joye-Co/jiajia-mcp/blob/main/docs/mcp.md「层级与限额」）。
-- 两张表粒度不同，不合并：额度按客户端计，用量按客户端、接入工具类别、层级和工具计。
-- client 是带密钥的 IP 哈希（HMAC，密钥是 Worker secret MCP_CLIENT_HASH_KEY）或 key 的 id，从不存 IP 原文；
-- 不存查询原文、返回正文、内容 id 或 User-Agent。day 是 UTC 日期（YYYY-MM-DD），日额度在 UTC 00:00 重置。

-- 日额度：一条带上限的 upsert 同时检查和计数，被拒绝的请求不加。只需要当天的行，旧行由 Worker 的定时任务删掉。
CREATE TABLE mcp_quota_daily (
  day TEXT NOT NULL,
  client TEXT NOT NULL,
  calls INTEGER NOT NULL CHECK(calls >= 1),
  PRIMARY KEY(day, client)
) STRICT;

-- 用量：每次受理的 tools/call 在返回后加一行或累加。content_returns 是「成功返回内容」，周活只看它。
CREATE TABLE mcp_usage_daily (
  day TEXT NOT NULL,
  client TEXT NOT NULL,
  client_kind TEXT NOT NULL,
  tier TEXT NOT NULL CHECK(tier IN ('anonymous', 'account', 'member')),
  tool TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  zero_results INTEGER NOT NULL DEFAULT 0,
  content_returns INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day, client, client_kind, tier, tool)
) STRICT;
