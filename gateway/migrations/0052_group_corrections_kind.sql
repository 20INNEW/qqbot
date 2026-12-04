-- #1156: group_corrections is the pending area for behaviour rules not yet merged into src/persona.ts.
-- kind: 'rule' (rendered into every cloud turn and synced with the bot's data/corrections.json) or 'fact' (kept, not
-- rendered, not synced; the Worker never writes it: save_correction's facts go to the group's learning notes in
-- group_state_files). Rows from before this migration read as rules. The Worker refuses a new rule at the cap and
-- nothing is trimmed any more; this replaces 0031's "both keep the newest 40". Old code that inserts (id, t, text)
-- keeps working (default 'rule'). Schema only. Never edit an applied file.
ALTER TABLE group_corrections ADD COLUMN kind TEXT NOT NULL DEFAULT 'rule' CHECK(kind IN ('rule', 'fact'));
