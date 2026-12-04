-- #1092: one nightly site snapshot per Melbourne day or week. This file is 0046.
-- 0043 is #1103, 0044 is #1104, 0045 is #1105.
-- scripts/analytics-weekly.ts upserts a row.
-- The dashboard Worker only reads this table. Counts are already aggregated: no account id, email or QQ number.
-- The primary key is (period, day) so a range read for one period is one index range.
-- day is the Melbourne date (YYYY-MM-DD). For period week, day is the Monday that week starts.
-- excluded_sessions: distinct sessions of visitors removed entirely (any is_admin event, or an excluded account).
-- ask_rate_limited: 提问 with http_status 429 or rate_limited true. Those rows are not ask_failures.
-- ask_failures: 提问 minus 问夹夹回答成功 minus ask_rate_limited, never below 0.
-- ask_*_median: median of 问夹夹回答成功; null when that day has no successful answer.
-- ask_empty_retrieval: 提问 with retrieved 0, not counting rate-limited turns.
-- ask_entry_*: 问夹夹入口 counts for 右下角 and 顶栏.
-- searches / searches_zero_result: 站内搜索 counts; zero means empty or results 0.
-- login_page_opens: page views of /login. Unique visitors stay in json.
-- devices_registered: 注册 event count. First login creates the account; there is no separate device event.
-- onboarding_*: onboarding_step with action complete. step_name wins over the step number.
-- basis_version / note: the口径 version, and a note when the range had not reached the next local midnight.
-- json: desensitized top lists. written_at changes on a rerun; the metric columns are replaced by that run.
-- Schema only. Never edit an applied file.
CREATE TABLE analytics_snapshots (
  period TEXT NOT NULL CHECK(period IN ('day', 'week')),
  day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  excluded_sessions INTEGER NOT NULL CHECK(excluded_sessions >= 0),
  visitors INTEGER NOT NULL CHECK(visitors >= 0),
  pageviews INTEGER NOT NULL CHECK(pageviews >= 0),
  ask_questions INTEGER NOT NULL CHECK(ask_questions >= 0),
  ask_successes INTEGER NOT NULL CHECK(ask_successes >= 0),
  ask_failures INTEGER NOT NULL CHECK(ask_failures >= 0),
  ask_rate_limited INTEGER NOT NULL CHECK(ask_rate_limited >= 0),
  ask_first_token_ms_median INTEGER CHECK(ask_first_token_ms_median IS NULL OR ask_first_token_ms_median >= 0),
  ask_total_ms_median INTEGER CHECK(ask_total_ms_median IS NULL OR ask_total_ms_median >= 0),
  ask_empty_retrieval INTEGER NOT NULL CHECK(ask_empty_retrieval >= 0),
  ask_entry_bottom_right INTEGER NOT NULL CHECK(ask_entry_bottom_right >= 0),
  ask_entry_top_bar INTEGER NOT NULL CHECK(ask_entry_top_bar >= 0),
  searches INTEGER NOT NULL CHECK(searches >= 0),
  searches_zero_result INTEGER NOT NULL CHECK(searches_zero_result >= 0),
  login_page_opens INTEGER NOT NULL CHECK(login_page_opens >= 0),
  login_successes INTEGER NOT NULL CHECK(login_successes >= 0),
  devices_registered INTEGER NOT NULL CHECK(devices_registered >= 0),
  onboarding_welcome INTEGER NOT NULL CHECK(onboarding_welcome >= 0),
  onboarding_first_question INTEGER NOT NULL CHECK(onboarding_first_question >= 0),
  onboarding_bind_qq INTEGER NOT NULL CHECK(onboarding_bind_qq >= 0),
  basis_version TEXT NOT NULL CHECK(length(basis_version) BETWEEN 1 AND 40),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 500),
  json TEXT NOT NULL CHECK(length(json) BETWEEN 2 AND 100000),
  written_at TEXT NOT NULL CHECK(length(written_at) BETWEEN 20 AND 40),
  PRIMARY KEY(period, day)
) STRICT;
