-- #334 第 7 项: state of the group Worker's "我的问答" writer for cloud groups (src/accounts/cloud-workspace.ts).
-- The objects themselves are in R2 (SESSION_BUCKET, workspace/cloud/v1/<account id>.json); D1 keeps only run state:
-- times, a lease, a fingerprint of listed keys. No QQ number, no email, no message text.
-- Internal: no route reads this table. A staging bot with QQBOT_CLOUD_WORKSPACE=1 reads `since` through the entries
-- endpoint (SELECT only).
-- Schema only: no data, no PRAGMA, no transaction. Never edit an applied file.
-- Apply on qqbot-database-staging only. The production database waits for Joye.

-- since:       the cut-off (ISO time). The cloud objects hold the cloud groups' messages from here on, the origin's the
--              rest. Written once, by the first run; never moved.
-- cursor:      the last store day a run finished, so a run after an outage reads the days it missed.
-- fingerprint: sha256 of what the last finished run read (segment keys, bound accounts, window); unchanged means skip.
-- lease:       "<expires ISO> <token>", one run at a time.
CREATE TABLE cloud_workspace_meta (
  key TEXT PRIMARY KEY CHECK(key IN ('since', 'cursor', 'fingerprint', 'lease')),
  value TEXT NOT NULL
) STRICT;
