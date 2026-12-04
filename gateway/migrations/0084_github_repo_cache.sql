-- #1693: read_github_repo 的跨 isolate 缓存。一行是某个公开仓库某次提交上、已经按限额裁过的工具文本
-- （不是整仓）。repo 是小写的 owner/repo，sha 是这次提交。过期行读的时候跳过，下次写入这个仓库时删掉。
-- 不存令牌。纯新增。先应用再部署。没应用时读取照常走 GitHub，只是没有这份共享缓存。
CREATE TABLE github_repo_cache (
  repo TEXT NOT NULL CHECK(length(repo) BETWEEN 3 AND 201),
  sha TEXT NOT NULL CHECK(length(sha) = 40),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 90000),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (repo, sha)
) STRICT;
CREATE INDEX github_repo_cache_repo ON github_repo_cache(repo, expires_at);
