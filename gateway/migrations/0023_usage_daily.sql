-- #796: accounts active per Melbourne day, and known crawlers' page fetches per day. Same structure as the last
-- step of MIGRATIONS in src/accounts/store.ts. Counts only: no IP, no full User-Agent, no address.
-- account_days is written with INSERT OR IGNORE, so a second request of the day changes nothing. Deleting an
-- account cascades through the indexed user_id. users(created_at) serves the admin card's new-account count.
-- 0015–0021 are held for in-flight PRs; 0022 is attributions. Schema only. Never edit an applied file.
CREATE TABLE account_days (
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY(day, user_id)
) STRICT;
CREATE INDEX account_days_user ON account_days(user_id);
CREATE TABLE crawler_daily (
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  bot TEXT NOT NULL CHECK(length(bot) BETWEEN 1 AND 40),
  kind TEXT NOT NULL CHECK(kind IN ('home','qa','answer','k','topics','sitemap','robots','llms','other')),
  status TEXT NOT NULL CHECK(status IN ('2xx','3xx','4xx','5xx')),
  count INTEGER NOT NULL CHECK(count > 0),
  PRIMARY KEY(day, bot, kind, status)
) STRICT;
CREATE INDEX users_created ON users(created_at);
