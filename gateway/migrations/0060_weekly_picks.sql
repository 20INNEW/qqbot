-- #1207: the weekly picks draft. One row per week (the Melbourne Monday that starts it),
-- written only by the staging Worker's scheduled run or an admin's manual POST. Rewriting a week replaces its row.
-- status: 'pending' (待审, what the generator always writes), 'published' (已发布) or 'withdrawn' (撤回). Only the admin publish/withdraw
-- entry (#1211) sets the last two; the public reader reads 'published' rows only. picks = items in draft (3 or more is a full week).
-- draft is the sanitized JSON built from public_qa rows only: no QQ id, group id, email or nickname.
-- Schema only. Never edit an applied file. Additive: apply before deploying the Worker that reads it (#1008).
CREATE TABLE weekly_picks (
  week TEXT PRIMARY KEY CHECK(week GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'published', 'withdrawn')),
  eligible INTEGER NOT NULL CHECK(eligible >= 0),
  picks INTEGER NOT NULL DEFAULT 0 CHECK(picks >= 0 AND picks <= 7),
  draft TEXT NOT NULL CHECK(length(draft) <= 60000),
  generated_at TEXT NOT NULL CHECK(length(generated_at) = 24 AND generated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*Z')
) STRICT;
