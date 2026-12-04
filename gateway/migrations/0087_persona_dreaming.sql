-- #1718: Nightly/weekly persona dreaming on D1.
-- dream_persona holds the single active digital-twin overlay (mindset, current focus & stances, multi-scale voice
-- samples) rendered deterministically into cloud group system prompts; updated at night so daytime prefix caches hold.
-- dream_takes holds evolving stances, product critiques and group slang with supersedes/expiry/lock metadata for
-- recency-weighted corpus_search. dream_runs audits every run and keeps before_persona for one-step rollback.
-- No member QQ number, group number or member nickname is stored here. Additive: apply before deploying (#1008).

CREATE TABLE dream_persona (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  mindset TEXT NOT NULL DEFAULT '' CHECK (length(mindset) <= 8000),
  focus TEXT NOT NULL DEFAULT '' CHECK (length(focus) <= 12000),
  voice_samples TEXT NOT NULL DEFAULT '' CHECK (length(voice_samples) <= 16000),
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  last_day TEXT CHECK (last_day IS NULL OR last_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  lease_owner TEXT CHECK (lease_owner IS NULL OR length(lease_owner) <= 80),
  lease_until INTEGER NOT NULL DEFAULT 0 CHECK (lease_until >= 0),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE dream_takes (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 8 AND 64 AND id NOT GLOB '*[^0-9a-z_-]*'),
  topic TEXT NOT NULL CHECK (length(topic) BETWEEN 1 AND 200),
  stance TEXT NOT NULL CHECK (length(stance) BETWEEN 1 AND 4000),
  confidence TEXT NOT NULL DEFAULT 'established' CHECK (confidence IN ('established', 'recent')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'expired', 'withdrawn')),
  superseded_by TEXT CHECK (superseded_by IS NULL OR length(superseded_by) BETWEEN 8 AND 64),
  observed_at TEXT NOT NULL,
  expires_at TEXT,
  locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('chat', 'blog', 'correction', 'bootstrap')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX dream_takes_active ON dream_takes(status, observed_at DESC);

CREATE TABLE dream_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('nightly', 'weekly', 'bootstrap', 'manual')),
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  episodes INTEGER NOT NULL DEFAULT 0 CHECK (episodes >= 0),
  input_chars INTEGER NOT NULL DEFAULT 0 CHECK (input_chars >= 0),
  added INTEGER NOT NULL DEFAULT 0 CHECK (added >= 0),
  superseded INTEGER NOT NULL DEFAULT 0 CHECK (superseded >= 0),
  expired INTEGER NOT NULL DEFAULT 0 CHECK (expired >= 0),
  corrections_cleared INTEGER NOT NULL DEFAULT 0 CHECK (corrections_cleared >= 0),
  persona_updated INTEGER NOT NULL DEFAULT 0 CHECK (persona_updated IN (0, 1)),
  model TEXT NOT NULL CHECK (length(model) <= 120),
  before_persona TEXT CHECK (before_persona IS NULL OR length(before_persona) <= 40000),
  summary TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 8000)
) STRICT;

CREATE INDEX dream_runs_at ON dream_runs(at DESC);
