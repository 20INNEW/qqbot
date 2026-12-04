-- #973: the images each member last posted in a cloud group, for "post the picture, then @ the bot" (the bot's
-- in-process lastImages, src/vision.ts). One row per group and member; the latest image message replaces it.
-- files is a JSON array of at most 3 NapCat file selectors (connector/lib/group-turn.js imageFilesOf), never bytes,
-- URLs or paths. at is the router's receive time in ms; epoch is the group's conversation_epochs value (0007) then.
-- Rows past ten minutes are deleted on the group's next image. Schema only. Never edit an applied file.
CREATE TABLE group_recent_images (
  group_id TEXT NOT NULL CHECK(length(group_id) BETWEEN 1 AND 19),
  user_id TEXT NOT NULL CHECK(length(user_id) BETWEEN 1 AND 19),
  at INTEGER NOT NULL CHECK(at >= 0),
  epoch INTEGER NOT NULL CHECK(epoch >= 0),
  files TEXT NOT NULL CHECK(length(files) BETWEEN 2 AND 2000),
  PRIMARY KEY (group_id, user_id)
) STRICT;
