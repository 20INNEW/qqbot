-- #1434：报告列表的摘要按 projection_revision 缓存，所以 public_reports 的每次写入也要让版本号加一。
-- 0014 给其他公开表建了触发器，当时报告列表每次请求都直接读表，没有给它建。撤回一期报告、改报告正文
-- 或其来源，下一次请求就会读到新版本号并重建，不会继续返回缓存。只加触发器，不改表结构，向后兼容：
-- 先应用迁移再部署代码；反过来（先部署）则报告列表在迁移前最多缓存 5 分钟（缓存的 MAX_AGE_MS）。

CREATE TRIGGER public_reports_rev_i AFTER INSERT ON public_reports BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_reports_rev_u AFTER UPDATE ON public_reports BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_reports_rev_d AFTER DELETE ON public_reports BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
