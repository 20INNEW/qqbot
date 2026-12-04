-- #815: what the Worker needs to show attribution (#734) and levels (#741) on the public routes it answers.
-- Same structure as the last step of MIGRATIONS in src/accounts/store.ts. The origin writes both tables through
-- the account endpoint.
-- contributor_labels: the internal pseudonym of an account that turned attribution on or hid its level, and the
-- QQ id it was worked out from. Nobody else has a row. The Worker joins it with the live attributions, level_display
-- and qq_bindings rows, so turning a setting off or unbinding takes effect without waiting for a copy.
-- contributor_levels: the public part of the origin's level snapshot. No score, no breakdown.
-- Schema only. Never edit an applied file.
CREATE TABLE contributor_labels (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  qq_id INTEGER NOT NULL CHECK(qq_id > 0),
  label TEXT NOT NULL CHECK(label GLOB '群友[1-9]*'),
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE contributor_levels (
  label TEXT PRIMARY KEY CHECK(label GLOB '群友[1-9]*'),
  rank INTEGER NOT NULL CHECK(rank BETWEEN 1 AND 4),
  months INTEGER NOT NULL CHECK(months >= 0),
  ranked_up_on TEXT CHECK(ranked_up_on IS NULL OR ranked_up_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
) STRICT;
