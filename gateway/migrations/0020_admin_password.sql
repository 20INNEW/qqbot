-- Dashboard admin password hash written by the Worker's change-password (#735). At most one row, id 1.
-- Login reads this row first and falls back to the DASHBOARD_PASSWORD_HASH secret while it is absent.
-- Deleting the row is the reset: login goes back to the secret. Sessions stay in admin_sessions (0013).
-- No origin SQL endpoint can name this table. 0014 through 0019 are reserved in the schema tests for other open changes.
-- IF NOT EXISTS: the table may already have been created from the D1 console.
-- Apply on the staging database first. Do not apply this file to production until that step is confirmed.

CREATE TABLE IF NOT EXISTS admin_password (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  hash TEXT NOT NULL CHECK(hash GLOB 'scrypt:*'),
  updated_at TEXT NOT NULL
) STRICT;
