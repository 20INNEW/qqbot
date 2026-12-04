-- #734: opt-in attribution. Same structure as the last step of MIGRATIONS in src/accounts/store.ts.
CREATE TABLE attributions (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 20),
  name_key TEXT NOT NULL,
  link TEXT CHECK(link IS NULL OR length(link) BETWEEN 1 AND 200),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX attributions_on ON attributions(name_key) WHERE enabled = 1;
