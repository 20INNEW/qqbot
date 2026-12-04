-- #876: the admin's corrections and each cloud group's model choice, read and written on both sides.
-- group_corrections: one row per correction (src/corrections-text.ts; id = correctionId(t, text)). The cloud group
-- Worker's save_correction inserts; the bot's dashboard process syncs data/corrections.json with it every minute
-- (src/dashboard/prompt-state-copy.ts). Both keep the newest 40 by t. A row deleted here is deleted on the bot too.
-- group_models: the cloud group's model alias (src/model-aliases.js), written by the Worker's switch_model. The bot
-- copy only inserts a group's row from its data/group-models file when there is none.
-- Schema only. Never edit an applied file.
CREATE TABLE group_corrections (
  id TEXT PRIMARY KEY CHECK(length(id) = 32),
  t TEXT NOT NULL,
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 300)
) STRICT;
CREATE INDEX group_corrections_t ON group_corrections(t);
CREATE TABLE group_models (
  group_id INTEGER PRIMARY KEY CHECK(group_id > 0),
  alias TEXT NOT NULL CHECK(length(alias) BETWEEN 1 AND 40),
  switched_at TEXT NOT NULL
) STRICT;
