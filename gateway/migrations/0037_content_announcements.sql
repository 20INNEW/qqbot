-- #870: blog and notes announcements from the cloud group Worker.
-- content_announcement_ledger has one row (id = 1). body is the bot's state.json document, unchanged in shape
-- (src/content-announcement-core.ts parseState), so the two ledgers can be compared or copied as they are; NULL
-- before the baseline. lease_owner / lease_until serialize a whole check (read, send, write), the role of the bot's
-- article-lock: the queue consumer and the admin tool never send at the same time.
-- content_announcement_events is the bot's vercel/events.sqlite: one row per accepted deployment, the deployment id
-- is the idempotency key. No user, URL, title or group id in either table. Schema only. Never edit an applied file.
CREATE TABLE content_announcement_ledger (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  body TEXT CHECK(body IS NULL OR length(body) BETWEEN 2 AND 2000000),
  lease_owner TEXT CHECK(lease_owner IS NULL OR length(lease_owner) BETWEEN 1 AND 64),
  lease_until INTEGER NOT NULL DEFAULT 0 CHECK(lease_until >= 0),
  updated_at INTEGER NOT NULL DEFAULT 0 CHECK(updated_at >= 0)
) STRICT;

CREATE TABLE content_announcement_events (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 160),
  deployment TEXT NOT NULL UNIQUE CHECK(length(deployment) BETWEEN 1 AND 160),
  event TEXT NOT NULL CHECK(length(event) BETWEEN 2 AND 4096),
  status TEXT NOT NULL CHECK(status IN ('received', 'processing', 'retry', 'done', 'error')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  next_at INTEGER NOT NULL CHECK(next_at >= 0),
  received_at INTEGER NOT NULL CHECK(received_at >= 0),
  updated_at INTEGER NOT NULL CHECK(updated_at >= 0),
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 80),
  sent INTEGER NOT NULL DEFAULT 0 CHECK(sent >= 0),
  held INTEGER NOT NULL DEFAULT 0 CHECK(held >= 0)
) STRICT;

CREATE INDEX content_announcement_events_received ON content_announcement_events(received_at);
