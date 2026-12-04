-- #1087: admin metrics count refusal_hits by time. The table's only key was (group_id, message_id),
-- so a range on at scanned the table. The count returns a number and no id. Schema only. Never edit an applied
-- file.
CREATE INDEX refusal_hits_at ON refusal_hits(at);
