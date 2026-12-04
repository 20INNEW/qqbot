-- #334 第 3 项: state of the group Worker's content jobs (knowledge extraction, entry distillation and automatic
-- publishing) for cloud groups. Derived data only: dedupe keys are sha256 of kind + normalized topic, the meta rows
-- are leases and run state. No QQ number, no email, no message text.
-- Internal: no route reads these tables.
-- Schema only: no data, no PRAGMA, no transaction. Never edit an applied file.
-- Apply on qqbot-database-staging only. The production database waits for Joye.

-- Knowledge dedupe (knowledge.ts dedupeKeyOf): sha256("<kind>|<topic without case or whitespace>")[:16] → the item.
CREATE TABLE dashboard_knowledge_keys (
  dedupe_key TEXT PRIMARY KEY CHECK(length(dedupe_key) = 16 AND dedupe_key GLOB '[0-9a-f]*'),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 1 AND 64)
) STRICT;

-- knowledge_lease / entries_lease: "<expires ISO> <token>", one run of each job at a time.
-- knowledge_keys: the review revision the dedupe keys were last completed at.
-- entries_state: the cloud distill's failure streak (head source, count, retry time), apart from the bot's distill_state.
CREATE TABLE cloud_content_meta (
  key TEXT PRIMARY KEY CHECK(key IN ('knowledge_lease', 'knowledge_keys', 'entries_lease', 'entries_state')),
  value TEXT NOT NULL
) STRICT;

-- Never holds a row. A batch that planned from a row it read first inserts 0 here when that row changed meanwhile;
-- the CHECK fails and D1 rolls the whole batch back (an admin's edit or decision wins over the job).
CREATE TABLE cloud_batch_guard (
  ok INTEGER NOT NULL CHECK(ok = 1)
) STRICT;
