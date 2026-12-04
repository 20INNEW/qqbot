-- The parts of the bot's group system prompt that live on the Mac mini, copied for the cloud group Worker so a cloud
-- group gets the same prompt as a bot group: the admin's corrections (getCorrectionsText()), the admin lists
-- (admins, groups, groupAdmins as JSON) and each cloud group's entertainment switch ('1' or '0').
-- Keys: 'corrections', 'policy', 'entertainment:<group id>'. Written only by the bot's copy
-- (src/dashboard/prompt-state-copy.ts, through the entries endpoint); read only by the group Worker per turn
-- (src/group-agent/prompt.ts). Schema only. Never edit an applied file.
CREATE TABLE group_prompt_state (
  key TEXT PRIMARY KEY CHECK(key IN ('corrections', 'policy') OR key GLOB 'entertainment:[1-9]*'),
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
