-- #1154: how far the group Worker has copied each cloud group's R2 rows (cloud-groups/<group>/) into group_messages
-- (0050). One row per group. through_day: every store day up to it has been read whole and inserted (resumable: the
-- next run starts the day after). live_day: the store day the first run saw; /ingest writes D1 from the deploy that
-- ships this job, so once through_day reaches live_day every row before the dual write is in D1 and complete is 1.
-- history_search reads D1 only for a complete group (src/group-agent/history-search.ts). No message content.
-- Schema only. Never edit an applied file. Additive: apply before deploying the Worker that writes it (#1008).
CREATE TABLE group_messages_backfill (
  group_id INTEGER PRIMARY KEY CHECK(group_id > 0),
  through_day TEXT NOT NULL CHECK(through_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  live_day TEXT NOT NULL CHECK(live_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  complete INTEGER NOT NULL DEFAULT 0 CHECK(complete IN (0, 1)),
  copied INTEGER NOT NULL DEFAULT 0 CHECK(copied >= 0),
  updated_at TEXT NOT NULL
) STRICT;
