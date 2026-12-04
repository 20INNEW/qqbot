-- #1035: mail a site user turned on themselves (weekly digest, release notes), sent by the site Worker's cron.
-- Same as the local account store's migration in src/accounts/store.ts.

-- One switch per account and kind. No row, or enabled=0, means no mail.
CREATE TABLE mail_subscriptions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('weekly', 'release')),
  enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, kind)
) STRICT;

CREATE INDEX mail_subscriptions_on ON mail_subscriptions(kind, user_id) WHERE enabled = 1;

-- One row per weekly report or release version, written once. `content` is the shared part of the mail (public
-- content only), so every recipient of one issue gets the same text even if entries change while it is sent.
CREATE TABLE mail_issues (
  kind TEXT NOT NULL CHECK(kind IN ('weekly', 'release')),
  issue TEXT NOT NULL CHECK(length(issue) BETWEEN 1 AND 80),
  status TEXT NOT NULL CHECK(status IN ('sending', 'done', 'skipped')),
  reason TEXT,
  content TEXT CHECK(content IS NULL OR json_valid(content)),
  created_at TEXT NOT NULL,
  finished_at TEXT,
  PRIMARY KEY(kind, issue)
) STRICT;

CREATE INDEX mail_issues_open ON mail_issues(created_at) WHERE status = 'sending';

-- One row per issue and account, claimed as 'sending' before the provider is called: at most one mail each.
CREATE TABLE mail_deliveries (
  kind TEXT NOT NULL,
  issue TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('sending', 'sent', 'failed')),
  at TEXT NOT NULL,
  PRIMARY KEY(kind, issue, user_id),
  FOREIGN KEY(kind, issue) REFERENCES mail_issues(kind, issue)
) STRICT;

CREATE INDEX mail_deliveries_user ON mail_deliveries(user_id);
CREATE INDEX mail_deliveries_at ON mail_deliveries(at);
