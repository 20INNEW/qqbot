-- #1004: drops two account tables of 0001. web_turns held the #270 web turns; the account store's step 8 copied them
-- into agent_threads / agent_thread_turns and nothing has written it since (0 rows on both databases).
-- agent_qq_thread_reads held the read mark of the web "QQ 私聊" thread; QQ private chat is off (#852), so that thread
-- is never unread now and nothing reads or writes the mark. Same step as the last one of src/accounts/store.ts
-- MIGRATIONS. Apply only after the code that no longer touches them is deployed.
-- Schema only. Never edit an applied file.
DROP TABLE web_turns;
DROP TABLE agent_qq_thread_reads;
