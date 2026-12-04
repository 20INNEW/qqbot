-- Entries on the site D1 (#335, the first slice of #366 step 2).
-- Same schema as src/entries/store.ts after its local migrations, including the trigram index.
-- test/entries-d1-schema.ts keeps the two equal. Never edit an applied file: append the next number.
-- Schema only: no data, no PRAGMA, no transaction.

CREATE TABLE entries (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 80),
     conclusion TEXT NOT NULL CHECK(length(conclusion) BETWEEN 1 AND 300),
     points TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(points) AND json_type(points) = 'array'),
     type TEXT NOT NULL CHECK(type IN ('method','concept','comparison','link','career','industry','discussion')),
     -- Discussions only: {"sides":[{"label","reasons":[]}],"consensus":""}.
     discussion TEXT CHECK(discussion IS NULL OR json_valid(discussion)),
     topic_id TEXT,
     step INTEGER CHECK(step IS NULL OR step >= 0),
     as_of TEXT NOT NULL CHECK(as_of GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
     may_expire INTEGER NOT NULL DEFAULT 0 CHECK(may_expire IN (0,1)),
     status TEXT NOT NULL CHECK(status IN ('draft','published','hidden')),
     featured INTEGER NOT NULL DEFAULT 0 CHECK(featured IN (0,1)),
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     CHECK((step IS NULL) OR (topic_id IS NOT NULL))
   ) STRICT;
   CREATE INDEX entries_status_updated ON entries(status, updated_at);
   CREATE TABLE entry_sources (
     entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
     source_id TEXT NOT NULL CHECK(source_id GLOB '[0-9a-f]*' AND length(source_id) = 24),
     PRIMARY KEY(entry_id, source_id)
   ) STRICT;
   CREATE INDEX entry_sources_source ON entry_sources(source_id);
   CREATE TABLE entry_related (
     entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
     related_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
     PRIMARY KEY(entry_id, related_id),
     CHECK(entry_id != related_id)
   ) STRICT;
   CREATE TABLE entry_revisions (
     seq INTEGER PRIMARY KEY,
     entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
     at TEXT NOT NULL,
     summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 200)
   ) STRICT;
   -- Trigram index: substring search works for Chinese without a word segmenter.
   CREATE VIRTUAL TABLE entries_fts USING fts5(entry_id UNINDEXED, body, tokenize='trigram');

CREATE TABLE distill_sources (
     source_id TEXT PRIMARY KEY CHECK(source_id GLOB '[0-9a-f]*' AND length(source_id) = 24),
     outcome TEXT NOT NULL CHECK(outcome IN ('entry','skipped')),
     entry_id TEXT REFERENCES entries(id) ON DELETE SET NULL,
     reason TEXT,
     at TEXT NOT NULL
   ) STRICT;
   CREATE TABLE distill_state (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
   -- A proposed update to a published entry waits here; the published version stays visible until an admin applies it.
   CREATE TABLE entry_pending (
     entry_id TEXT PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
     payload TEXT NOT NULL CHECK(json_valid(payload)),
     summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 200),
     at TEXT NOT NULL
   ) STRICT;

CREATE TABLE entry_nominations (
     entry_id TEXT PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
     reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 60),
     nominated_at TEXT NOT NULL,
     decision TEXT CHECK(decision IS NULL OR decision IN ('confirmed','rejected')),
     decided_at TEXT,
     CHECK((decision IS NULL) = (decided_at IS NULL))
   ) STRICT;
