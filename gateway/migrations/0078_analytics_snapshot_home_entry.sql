-- PR #1472 made the home page the 问夹夹 box. Asking there reports 问夹夹入口 with entry 首页, and the home no longer
-- shows the 右下角 button or the 顶栏 问夹夹 button, so ask_entry_bottom_right and ask_entry_top_bar miss most asks.
-- ask_entry_home: 问夹夹入口 count for 首页, written from basis_version 2026-11-02. Rows written earlier read 0.
-- Additive: code from before this migration does not name the column; its upsert leaves the value alone.
-- Schema only. Never edit an applied file.
ALTER TABLE analytics_snapshots ADD COLUMN ask_entry_home INTEGER NOT NULL DEFAULT 0 CHECK(ask_entry_home >= 0);
