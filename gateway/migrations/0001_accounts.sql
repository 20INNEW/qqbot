-- The site database on D1 (#324), one numbered sequence for every domain stored in it.
-- 0001: the account store, as src/accounts/store.ts reaches it after its 10 local migrations; generated
-- from those migrations, and test/account-d1-schema.ts keeps the two equal. Never edit an applied file:
-- add the next numbered file (with the next local migration step for account tables).

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','disabled'))
) STRICT;

CREATE TABLE email_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  used INTEGER NOT NULL DEFAULT 0 CHECK(used IN (0,1))
, link_hash TEXT) STRICT;

CREATE TABLE user_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
) STRICT;

CREATE INDEX user_sessions_user ON user_sessions(user_id);

CREATE TABLE qq_bindings (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  qq_id INTEGER NOT NULL CHECK(qq_id > 0),
  status TEXT NOT NULL CHECK(status IN ('bound','unbound')),
  bound_at TEXT NOT NULL,
  unbound_at TEXT,
  CHECK((status = 'bound') = (unbound_at IS NULL))
) STRICT;

CREATE UNIQUE INDEX qq_bindings_live_user ON qq_bindings(user_id) WHERE status = 'bound';

CREATE UNIQUE INDEX qq_bindings_live_qq ON qq_bindings(qq_id) WHERE status = 'bound';

CREATE TABLE binding_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK(used IN (0,1))
) STRICT;

CREATE TABLE account_events (
  seq INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('created','bound','unbound','membership_lost','deleted')),
  at TEXT NOT NULL
) STRICT;

CREATE TABLE login_counters (
  day TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('email','ip','global')),
  key TEXT NOT NULL,
  count INTEGER NOT NULL CHECK(count > 0),
  PRIMARY KEY(day, scope, key)
) STRICT;

CREATE TABLE bind_confirmations (
  code_hash TEXT PRIMARY KEY REFERENCES binding_codes(code_hash) ON DELETE CASCADE,
  qq_id INTEGER NOT NULL UNIQUE CHECK(qq_id > 0),
  expires_at TEXT NOT NULL
) STRICT;

CREATE TABLE group_membership (
  qq_id INTEGER PRIMARY KEY CHECK(qq_id > 0),
  in_group INTEGER NOT NULL CHECK(in_group IN (0,1)),
  checked_at TEXT NOT NULL
) STRICT;

CREATE TABLE web_agent_usage (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  count INTEGER NOT NULL CHECK(count > 0),
  PRIMARY KEY(day, user_id)
) STRICT;

CREATE TABLE user_visits (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  seen_at TEXT NOT NULL
) STRICT;

CREATE UNIQUE INDEX email_codes_link ON email_codes(link_hash) WHERE link_hash IS NOT NULL;

CREATE TABLE web_turns (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL
) STRICT;

CREATE INDEX web_turns_user ON web_turns(user_id, at);

CREATE TABLE guest_counters (
  day TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('ip','global')),
  key TEXT NOT NULL,
  count INTEGER NOT NULL CHECK(count > 0),
  PRIMARY KEY(day, scope, key)
) STRICT;

CREATE TABLE agent_threads (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(origin = 'web' OR origin GLOB 'qa:?*' OR origin GLOB 'entry:?*'),
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_read_at TEXT,
  PRIMARY KEY(user_id, id)
) STRICT;

CREATE TABLE agent_thread_turns (
  user_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  id TEXT NOT NULL,
  at TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  PRIMARY KEY(user_id, thread_id, id),
  FOREIGN KEY(user_id, thread_id) REFERENCES agent_threads(user_id, id) ON DELETE CASCADE
) STRICT;

CREATE INDEX agent_thread_turns_at ON agent_thread_turns(user_id, thread_id, at);

CREATE TABLE agent_qq_thread_reads (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_read_at TEXT NOT NULL
) STRICT;

CREATE TABLE withdrawal_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL CHECK(question_id GLOB '[0-9a-f]*' AND length(question_id) = 24),
  reason TEXT CHECK(reason IS NULL OR length(reason) BETWEEN 1 AND 200),
  status TEXT NOT NULL CHECK(status IN ('pending','withdrawn','rejected')),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  CHECK((status = 'pending') = (decided_at IS NULL))
) STRICT;

CREATE UNIQUE INDEX withdrawal_requests_open ON withdrawal_requests(question_id) WHERE status = 'pending';

CREATE INDEX withdrawal_requests_user ON withdrawal_requests(user_id, question_id, created_at);

CREATE INDEX email_codes_expires ON email_codes(expires_at);

CREATE INDEX binding_codes_user ON binding_codes(user_id);

CREATE INDEX binding_codes_expires ON binding_codes(expires_at);

CREATE INDEX qq_bindings_user ON qq_bindings(user_id);

CREATE INDEX account_events_user ON account_events(user_id, at);

CREATE INDEX web_agent_usage_user ON web_agent_usage(user_id);
