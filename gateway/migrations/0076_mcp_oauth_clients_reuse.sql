-- #1557：同名同回调的客户端只留一行，注册时按这个键沿用（gateway/worker/mcp-oauth.js）。
-- 索引不是 UNIQUE：迁移先于代码应用，旧代码注册时每次随机一个 client_id 直接 INSERT，唯一索引会让它的第二次注册失败（500）。
-- 旧代码都下线后再在后续迁移里换成唯一索引。
-- 先合并已有的重复行：授权挪到每组最早的 client_id 上；挪不过去的（同一账号在两个重复客户端上各有一条授权）
-- 随重复客户端的外键一起删除，该账号在这个客户端上仍保留一条授权。
UPDATE OR IGNORE mcp_oauth_grants
SET client_id = (SELECT k.client_id FROM mcp_oauth_clients k JOIN mcp_oauth_clients c ON k.client_name = c.client_name AND k.redirect_uris = c.redirect_uris
                 WHERE c.client_id = mcp_oauth_grants.client_id ORDER BY k.created_at, k.client_id LIMIT 1);

DELETE FROM mcp_oauth_clients
WHERE client_id <> (SELECT k.client_id FROM mcp_oauth_clients k
                    WHERE k.client_name = mcp_oauth_clients.client_name AND k.redirect_uris = mcp_oauth_clients.redirect_uris
                    ORDER BY k.created_at, k.client_id LIMIT 1);

CREATE INDEX mcp_oauth_clients_reuse ON mcp_oauth_clients(client_name, redirect_uris);
