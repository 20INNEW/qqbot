-- #1463: cooldown for the group answer delivery failure alert (src/group-agent/watch.ts checkDeliveryFailureRate).
-- The rate is over all groups, so the state is one row. It is not a row of group_agent_alert_state: that table is
-- one row per group and the health metrics count its rows as groups. Old code does not read this table.
-- Schema only. Never edit an applied file.
CREATE TABLE group_agent_delivery_alert (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  alerted_at INTEGER NOT NULL
) STRICT;
