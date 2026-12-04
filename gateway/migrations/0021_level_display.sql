-- #741: contributor level display. Same structure as the last step of MIGRATIONS in src/accounts/store.ts.
CREATE TABLE level_display (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1)),
  seen_rank INTEGER NOT NULL DEFAULT 1 CHECK(seen_rank BETWEEN 1 AND 4),
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX level_display_hidden ON level_display(user_id) WHERE hidden = 1;
