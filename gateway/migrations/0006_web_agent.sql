-- Web agent on the stateless Worker (#326). Schema only: no data, no PRAGMA, no transaction.
-- Search reads entries_fts (0004) and public_qa_fts with FTS5 MATCH. Do not add a LIKE query.
-- public_qa is the public Q&A projection only: no nicknames and no QQ ids.
-- web_agent_locks serializes one in-flight turn per account or guest. It is not a conversation store.

CREATE TABLE public_qa (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 8 AND 64),
  question TEXT NOT NULL CHECK(length(question) BETWEEN 1 AND 4000),
  answer TEXT NOT NULL CHECK(length(answer) BETWEEN 1 AND 8000),
  asked_on TEXT NOT NULL CHECK(asked_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  url TEXT CHECK(url IS NULL OR (length(url) BETWEEN 1 AND 200 AND substr(url, 1, 1) = '/')),
  visitor INTEGER NOT NULL CHECK(visitor IN (0, 1))
) STRICT;

CREATE VIRTUAL TABLE public_qa_fts USING fts5(qa_id UNINDEXED, body, tokenize='trigram');

CREATE TABLE web_agent_locks (
  holder TEXT PRIMARY KEY CHECK(length(holder) BETWEEN 2 AND 80),
  version INTEGER NOT NULL CHECK(version > 0),
  expires_at TEXT NOT NULL
) STRICT;

CREATE INDEX web_agent_locks_expires ON web_agent_locks(expires_at);
