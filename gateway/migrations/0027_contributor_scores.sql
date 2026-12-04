-- #858: what the Worker needs to answer GET /api/workspace/level the way the origin does (#741): each person's score
-- and breakdown, and the level thresholds of the snapshot. Same structure as the last step of MIGRATIONS in
-- src/accounts/store.ts. The origin writes both tables in its contributor copy pass (src/contributors/edge-copy.ts).
-- contributor_scores: keyed by the internal pseudonym, like contributor_levels; no account and no QQ id. Only the
-- workspace reads it, and only the row of the signed-in member's own pseudonym. Public routes never read it.
-- contributor_thresholds: the minimum score of each rank, from the snapshot.
-- Schema only. Never edit an applied file.
CREATE TABLE contributor_scores (
  label TEXT PRIMARY KEY CHECK(label GLOB '群友[1-9]*'),
  score INTEGER NOT NULL,
  answer INTEGER NOT NULL,
  useful INTEGER NOT NULL,
  correction INTEGER NOT NULL,
  interview INTEGER NOT NULL
) STRICT;
CREATE TABLE contributor_thresholds (
  rank INTEGER PRIMARY KEY CHECK(rank BETWEEN 1 AND 4),
  min_score INTEGER NOT NULL
) STRICT;
