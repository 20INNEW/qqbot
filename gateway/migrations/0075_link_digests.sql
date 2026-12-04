-- #1333：夹夹解读过的链接。同一链接只抓一次，正文和解读摘要按规范化后的地址存 30 天；每条有一页解读页（只给登录用户看）。
-- key 是「群号 + 规范化地址」的 SHA-256 前 24 位十六进制（缓存按群分开，哈希不可逆推群号），也是解读页地址里的编号。不存群号、账号和 QQ 号：
-- 追问的问题只留去掉数字串和 @ 后的文字，群号只在 group_id 列里用来分群缓存、给「今天大家在读」按群过滤和判断谁能看追问，页面和接口从不输出。
CREATE TABLE link_digests (
  key TEXT PRIMARY KEY CHECK(length(key) = 24),
  group_id TEXT NOT NULL,
  url TEXT NOT NULL,
  host TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  points TEXT NOT NULL DEFAULT '[]',
  first_fetched_at INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

-- 每次有人让夹夹读这个链接记一行。hit=1：用了存下的正文，没有抓网页；hit=0：这一轮抓了网页。
CREATE TABLE link_digest_asks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL REFERENCES link_digests(key) ON DELETE CASCADE,
  group_id TEXT NOT NULL,
  day TEXT NOT NULL,
  asked_at INTEGER NOT NULL,
  hit INTEGER NOT NULL CHECK(hit IN (0, 1)),
  question TEXT NOT NULL
) STRICT;
CREATE INDEX link_digest_asks_day ON link_digest_asks(group_id, day);
CREATE INDEX link_digests_group ON link_digests(group_id, fetched_at);
CREATE INDEX link_digest_asks_key ON link_digest_asks(key, asked_at);

-- 解读页访问量，按天按页累加。
CREATE TABLE link_digest_views (
  day TEXT NOT NULL,
  key TEXT NOT NULL REFERENCES link_digests(key) ON DELETE CASCADE,
  views INTEGER NOT NULL CHECK(views >= 1),
  PRIMARY KEY(day, key)
) STRICT;
