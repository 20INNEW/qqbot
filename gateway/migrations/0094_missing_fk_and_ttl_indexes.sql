-- #1769: pure additive compatible migration (apply before deploying, #1008).
-- Covers the 9 unindexed REFERENCES foreign keys and 9 query/TTL scan paths.
-- Does not rebuild mcp_oauth_grants (tracked separately in #1774).
-- Schema only: CREATE INDEX IF NOT EXISTS, no PRAGMA, no transactions.

-- 9 unindexed foreign keys (prevent full table scans on ON DELETE CASCADE / SET NULL / RESTRICT)
CREATE INDEX IF NOT EXISTS discussion_posts_parent ON discussion_posts(parent_id);
CREATE INDEX IF NOT EXISTS distill_sources_entry ON distill_sources(entry_id);
CREATE INDEX IF NOT EXISTS entry_related_related ON entry_related(related_id);
CREATE INDEX IF NOT EXISTS entry_revisions_entry ON entry_revisions(entry_id);
CREATE INDEX IF NOT EXISTS link_digest_views_key ON link_digest_views(key);
CREATE INDEX IF NOT EXISTS mcp_oauth_codes_grant ON mcp_oauth_codes(grant_id);
CREATE INDEX IF NOT EXISTS mcp_oauth_grants_client ON mcp_oauth_grants(client_id);
CREATE INDEX IF NOT EXISTS topic_labels_topic_id ON topic_labels(topic_id);
CREATE INDEX IF NOT EXISTS topic_labels_sub_id ON topic_labels(sub_id);

-- 9 missing query / TTL sweep indexes
CREATE INDEX IF NOT EXISTS mcp_oauth_clients_created ON mcp_oauth_clients(created_at);
CREATE INDEX IF NOT EXISTS mcp_oauth_codes_expiry ON mcp_oauth_codes(expires_at);
CREATE INDEX IF NOT EXISTS user_sessions_expires ON user_sessions(expires_at);
CREATE INDEX IF NOT EXISTS conversation_claims_time ON conversation_claims(time);
CREATE INDEX IF NOT EXISTS knowledge_gap_status_status_at ON knowledge_gap_status(status, status_at);
CREATE INDEX IF NOT EXISTS dashboard_knowledge_sources_item ON dashboard_knowledge_sources(item_id);
CREATE INDEX IF NOT EXISTS link_digests_expires ON link_digests(expires_at);
CREATE INDEX IF NOT EXISTS dream_takes_status_expires ON dream_takes(status, expires_at);
CREATE INDEX IF NOT EXISTS github_repo_cache_expires ON github_repo_cache(expires_at);
