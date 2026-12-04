-- #1558：/mcp 的分钟额度。限流绑定按节点计数、最终一致，并发突发拦不住；这里用 D1 的一条带上限的 upsert 精确计数。
-- minute 是 UTC 分钟序号（unix 毫秒 / 60000 取整），client 与 mcp_quota_daily 相同（带密钥的哈希，不存账号 id 原文）。
-- 被拒绝的请求不加；旧行由 Worker 的定时任务删掉。
CREATE TABLE mcp_quota_minute (
  minute INTEGER NOT NULL,
  client TEXT NOT NULL,
  calls INTEGER NOT NULL CHECK(calls >= 1),
  PRIMARY KEY(minute, client)
) STRICT;
