-- #960: the environment's default model, chosen on the admin page (the dashboard Worker's admin-models group).
-- model_settings: at most one row, id 1. primary_alias is a model alias the cloud group Worker can call; backup is a
-- JSON array of reviewed backup aliases, tried in order (src/model-settings.ts validates both before writing). No row
-- means the code default, official DeepSeek with no backup. Read by the group Worker per turn and per job run, and by
-- the bot's dashboard process every minute (src/dashboard/prompt-state-copy.ts, SELECT only through the entries
-- endpoint). A group's own row in group_models (0031) and entertainment mode still win over it.
-- model_settings_audit: one row per save, who (the admin login), when, and the value before and after as JSON.
-- Schema only. Never edit an applied file.
CREATE TABLE model_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  primary_alias TEXT NOT NULL CHECK(length(primary_alias) BETWEEN 1 AND 40),
  backup TEXT NOT NULL CHECK(json_valid(backup) AND json_type(backup) = 'array'),
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK(length(updated_by) BETWEEN 1 AND 200)
) STRICT;
CREATE TABLE model_settings_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL CHECK(length(actor) BETWEEN 1 AND 200),
  before TEXT NOT NULL CHECK(json_valid(before)),
  after TEXT NOT NULL CHECK(json_valid(after))
) STRICT;
CREATE INDEX model_settings_audit_at ON model_settings_audit(at);
