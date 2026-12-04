-- Track A dead-table cleanup (#1008, #1770, Refs #1768): drop 5 zero-reference zombie tables.
-- Incompatible migration: deploy code (zero references) BEFORE applying 0097.
-- Child table operator_send_groups is dropped before parent operator_send_submissions for FK safety.

DROP TABLE IF EXISTS operator_send_groups;
DROP TABLE IF EXISTS operator_send_submissions;
DROP TABLE IF EXISTS handoff_objects;
DROP TABLE IF EXISTS conversation_deliveries;
DROP TABLE IF EXISTS session_daily_stats;
