-- Group file metadata and the trigram index (#331, #366 step 6).
-- Bytes are not stored here. R2 keys are group-files/<group id>/<sha256>.
-- 0006 is reserved for #326. 0007 is conversation state (#330). This file stays 0008.
-- Local files.sqlite keeps files / file_pages / file_fts. The copy script maps them.
-- Search reads group_file_fts with MATCH. Do not replace that with LIKE.
-- Schema only: no data, no PRAGMA, no transaction. Never edit an applied file.

CREATE TABLE group_files (
  id TEXT PRIMARY KEY,
  group_id INTEGER NOT NULL CHECK(group_id > 0),
  uploader INTEGER NOT NULL CHECK(uploader > 0),
  message_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size > 0),
  sha256 TEXT CHECK(sha256 IS NULL OR (length(sha256) = 64 AND sha256 GLOB '[0-9a-f]*')),
  status TEXT NOT NULL CHECK(status IN ('pending','stored','oversize','failed','recalled','deleted')),
  parse TEXT NOT NULL DEFAULT 'none' CHECK(parse IN ('none','parsed','unsupported','failed')),
  error TEXT,
  uploaded_at TEXT NOT NULL,
  stored_at TEXT,
  UNIQUE (group_id, message_id, file_id)
) STRICT;
CREATE INDEX group_files_group ON group_files(group_id, uploaded_at);
CREATE INDEX group_files_status ON group_files(status, uploaded_at);
CREATE INDEX group_files_blob ON group_files(group_id, sha256, status);
CREATE INDEX group_files_stored_blob ON group_files(status, group_id, sha256, size);

CREATE TABLE group_file_pages (
  row_id TEXT NOT NULL,
  idx INTEGER NOT NULL CHECK(idx >= 0),
  text TEXT NOT NULL,
  PRIMARY KEY (row_id, idx)
) STRICT;

-- Trigram index: Chinese substring search without a word segmenter. group_id is filtered on every read.
CREATE VIRTUAL TABLE group_file_fts USING fts5(
  text,
  row_id UNINDEXED,
  group_id UNINDEXED,
  idx UNINDEXED,
  tokenize='trigram'
);
