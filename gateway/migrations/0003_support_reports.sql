-- #537: reader-submitted support reports. Attachment bytes are not in this database.
-- Same as local migration step 12 in src/accounts/store.ts.

CREATE TABLE support_reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  description TEXT NOT NULL CHECK(length(description) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX support_reports_user ON support_reports(user_id, created_at);

CREATE INDEX support_reports_created ON support_reports(created_at);

CREATE TABLE support_attachments (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL REFERENCES support_reports(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL CHECK(content_type IN ('image/jpeg','image/png','image/webp','image/gif','application/pdf')),
  size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 8388608),
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX support_attachments_user ON support_attachments(user_id);

CREATE INDEX support_attachments_report ON support_attachments(report_id);
