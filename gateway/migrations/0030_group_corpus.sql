-- corpus_search's sources for the cloud group Worker (#919), the same files and switches the bot reads on the Mac mini:
--   'file:<path>'      one corpus/ file (blog sync, about-*.md, soa-competition.md, user-notes/…), path relative to corpus/
--   'notes:<group id>' that group's learning notes as a JSON array of texts (data/group-knowledge/<group>/notes)
--   'public:<group id>' '1' when that group's shared Joye corpus is on, else '0'
--   'legacy'           the group the legacy user-notes belong to, or ''
-- hash is sha256 of value, so the copy compares without reading bodies. Written only by the bot's copy
-- (src/dashboard/corpus-copy.ts, through the entries endpoint); read only by the group Worker (src/group-agent/host-tools.ts).
-- No QQ number of a member, no message text. Schema only. Never edit an applied file.
CREATE TABLE group_corpus (
  key TEXT PRIMARY KEY CHECK(key GLOB 'file:?*' OR key GLOB 'notes:[1-9]*' OR key GLOB 'public:[1-9]*' OR key = 'legacy'),
  value TEXT NOT NULL,
  hash TEXT NOT NULL CHECK(length(hash) = 64 AND hash GLOB '[0-9a-f]*'),
  updated_at TEXT NOT NULL
) STRICT;
