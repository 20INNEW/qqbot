-- Keep every version of the Dreaming persona.
-- kv_state ('dream_persona', 'active') stays the one row readers use. Each dream_runs row now also keeps the
-- persona it wrote (after_persona, only when it changed the persona), so with before_persona every version stays.
-- A rollback appends its own dream_runs row (restored_from = the run it restored from) instead of writing kv_state
-- alone. cycle_id groups the passes of one cycle; from_day/day are the day range. cleared_corrections keeps the
-- group_corrections rows a run absorbed and deleted. dream_takes.run_id names the run that wrote each take and
-- ended_by_run the run that superseded or expired it. Older history needs no backfill: every earlier version is already some run's before_persona.
-- Additive: apply before deploying the code that writes these columns.

ALTER TABLE dream_runs ADD COLUMN after_persona TEXT CHECK (after_persona IS NULL OR length(after_persona) <= 40000);
ALTER TABLE dream_runs ADD COLUMN cycle_id TEXT CHECK (cycle_id IS NULL OR length(cycle_id) <= 80);
ALTER TABLE dream_runs ADD COLUMN from_day TEXT CHECK (from_day IS NULL OR from_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]');
ALTER TABLE dream_runs ADD COLUMN restored_from INTEGER;
ALTER TABLE dream_runs ADD COLUMN cleared_corrections TEXT CHECK (cleared_corrections IS NULL OR length(cleared_corrections) <= 40000);
ALTER TABLE dream_takes ADD COLUMN run_id INTEGER;
ALTER TABLE dream_takes ADD COLUMN ended_by_run INTEGER;
CREATE INDEX dream_takes_run ON dream_takes(run_id) WHERE run_id IS NOT NULL;
CREATE INDEX dream_takes_ended_by_run ON dream_takes(ended_by_run) WHERE ended_by_run IS NOT NULL;
