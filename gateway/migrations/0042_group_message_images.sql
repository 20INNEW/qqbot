-- #1036: every image of a cloud group message, as the relay stored it when the event arrived (connector/host/media.js
-- captureEventImages): the R2 key under group-images/<group>/<sha256>, or the #964 category of why it was not stored.
-- The group Worker writes one row per image at /ingest and reads it when a turn shows the image to the model, quotes
-- it, or see_image looks for the asker's earlier image (src/group-agent/message-images.ts). file is the NapCat
-- selector the turn names the image by (connector/lib/group-turn.js imageFilesOf), never bytes, URLs or paths.
-- at is the router's receive time in ms; epoch is the group's conversation_epochs value (0007) then. Rows past seven
-- days (the image expiry) are deleted on the group's next image. Schema only. Never edit an applied file.
CREATE TABLE group_message_images (
  group_id TEXT NOT NULL CHECK(length(group_id) BETWEEN 1 AND 19),
  message_id TEXT NOT NULL CHECK(length(message_id) BETWEEN 1 AND 21),
  file TEXT NOT NULL CHECK(length(file) BETWEEN 1 AND 512),
  user_id TEXT NOT NULL CHECK(length(user_id) BETWEEN 1 AND 19),
  at INTEGER NOT NULL CHECK(at >= 0),
  epoch INTEGER NOT NULL CHECK(epoch >= 0),
  r2_key TEXT CHECK(r2_key IS NULL OR length(r2_key) BETWEEN 1 AND 120),
  reason TEXT CHECK(reason IS NULL OR length(reason) BETWEEN 1 AND 81),
  PRIMARY KEY (group_id, message_id, file)
) STRICT;
CREATE INDEX group_message_images_at ON group_message_images(group_id, at);
CREATE INDEX group_message_images_user ON group_message_images(group_id, user_id, at);
