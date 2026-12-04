-- Markdown / PDF uploads in cloud groups (#880): the metadata of each file segment the router hands the group object,
-- so a later @ by the same person can read that file. No bytes and no text. Rows older than an hour are never read
-- and are deleted on the next write (src/group-agent/documents.ts CloudDocumentStore). `error` is the reviewed sentence
-- for a file that cannot be read (format, size, name). Schema only.
-- Never edit an applied file.
CREATE TABLE cloud_document_uploads (
  group_id TEXT NOT NULL CHECK(group_id GLOB '[1-9]*'),
  user_id TEXT NOT NULL CHECK(user_id GLOB '[1-9]*'),
  message_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size >= 0),
  error TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id, message_id, file_id)
) STRICT;
CREATE INDEX cloud_document_uploads_created ON cloud_document_uploads(created_at);
