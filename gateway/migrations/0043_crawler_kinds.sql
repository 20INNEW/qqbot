-- #1084: widen crawler_daily.kind. SQLite cannot ALTER a CHECK, so the table is rebuilt and every row is
-- copied unchanged. Old kind values still pass, so code that has not been deployed yet keeps writing.
-- Apply before the code that writes the new kinds: a new kind fails the old CHECK and the count is dropped.
-- The DROP and RENAME only exist to change the CHECK. Same step as the last one of src/accounts/store.ts
-- MIGRATIONS.
-- Schema only. Never edit an applied file.
CREATE TABLE crawler_daily_new (
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  bot TEXT NOT NULL CHECK(length(bot) BETWEEN 1 AND 40),
  kind TEXT NOT NULL CHECK(kind IN ('home','qa','answer','k','topics','sitemap','robots','llms','trends','interviews','reports','about','search','login','account','bind','workspace','admin','updates','unsubscribe','u','og','icon','mascot','other')),
  status TEXT NOT NULL CHECK(status IN ('2xx','3xx','4xx','5xx')),
  count INTEGER NOT NULL CHECK(count > 0),
  PRIMARY KEY(day, bot, kind, status)
) STRICT;
INSERT INTO crawler_daily_new (day, bot, kind, status, count)
  SELECT day, bot, kind, status, count FROM crawler_daily;
DROP TABLE crawler_daily;
ALTER TABLE crawler_daily_new RENAME TO crawler_daily;
