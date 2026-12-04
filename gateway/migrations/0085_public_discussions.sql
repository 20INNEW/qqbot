-- User-authored discussions linked to public sources. Pending posts are never part of public reads.
CREATE TABLE public_discussions (
  id TEXT PRIMARY KEY CHECK(length(id) = 36),
  source_id TEXT NOT NULL CHECK(length(source_id) = 24 AND source_id GLOB '[0-9a-f]*'),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX public_discussions_source ON public_discussions(source_id, created_at DESC);
CREATE INDEX public_discussions_created_by ON public_discussions(created_by);
