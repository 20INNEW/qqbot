-- #1619：skill 下载次数。只按三条固定公开路径计次，不存 User-Agent、IP 或账号。
-- day 是 UTC 日期，和 mcp_usage_daily 同一天界，周报按这个窗读。
-- 纯新增。先应用再部署。没应用时下载照常返回，计数写入失败只记日志。
CREATE TABLE skill_download_daily (
  day TEXT NOT NULL,
  path TEXT NOT NULL CHECK(path IN (
    '/.well-known/agent-skills/index.json',
    '/.well-known/agent-skills/jiajia/SKILL.md',
    '/.well-known/agent-skills/jiajia.zip'
  )),
  count INTEGER NOT NULL CHECK(count >= 1),
  PRIMARY KEY(day, path)
) STRICT;
