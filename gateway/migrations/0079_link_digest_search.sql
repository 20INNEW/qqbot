-- #1566 (P3): 夹夹解读搜索的两处改动。
-- 1) 搜索按「读者所在的群」找有解读的群，不再取全站最新 20 个群再过滤：对每个有解读的群查「这个读者在该群发过言」，
--    需要 (group_id, user_id) 索引，否则每次查询都要扫整个群的消息。
-- 2) 搜索限流改成 D1 计数（每账号每分钟一行），多个 isolate 共用；原来的内存计数只在单个 isolate 内有效。
CREATE INDEX group_messages_user ON group_messages(group_id, user_id);

CREATE TABLE link_digest_search_hits (
  minute INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  n INTEGER NOT NULL CHECK(n >= 1),
  PRIMARY KEY(minute, user_id)
) STRICT;
