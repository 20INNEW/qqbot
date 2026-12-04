-- Community posts and daily submission limits for public discussions.
CREATE TABLE discussion_posts (
  id TEXT PRIMARY KEY CHECK(length(id) = 36),
  discussion_id TEXT NOT NULL REFERENCES public_discussions(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES discussion_posts(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
  status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL,
  moderated_at TEXT
) STRICT;
CREATE INDEX discussion_posts_thread ON discussion_posts(discussion_id, status, created_at);
CREATE INDEX discussion_posts_user_id ON discussion_posts(user_id);
CREATE UNIQUE INDEX discussion_posts_one_root ON discussion_posts(discussion_id) WHERE parent_id IS NULL;
CREATE INDEX discussion_posts_pending ON discussion_posts(created_at, id) WHERE status = 'pending';

CREATE TABLE discussion_rate_limits (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  submissions INTEGER NOT NULL CHECK(submissions BETWEEN 1 AND 5),
  last_submission_id TEXT NOT NULL,
  PRIMARY KEY(user_id, day)
) STRICT;
