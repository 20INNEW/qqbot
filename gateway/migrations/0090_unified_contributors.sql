-- Step 1 (#1008): consolidate contributor profile settings (attributions, level_display, contributor_labels)
-- and contributor level snapshots (contributor_levels, contributor_scores) into contributor_profiles and
-- contributor_stats, and copy contributor_thresholds into kv_state(namespace='contributors', key='thresholds').
-- Legacy tables stay intact for backwards compatibility until Step 2 DROP.

CREATE TABLE contributor_profiles (
  account_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  qq_id INTEGER CHECK(qq_id IS NULL OR qq_id > 0),
  label TEXT CHECK(label IS NULL OR length(label) BETWEEN 1 AND 32),
  attribution_name TEXT CHECK(attribution_name IS NULL OR length(attribution_name) BETWEEN 1 AND 64),
  attribution_name_key TEXT UNIQUE CHECK(attribution_name_key IS NULL OR length(attribution_name_key) BETWEEN 1 AND 64),
  attribution_link TEXT CHECK(attribution_link IS NULL OR length(attribution_link) <= 300),
  attribution_enabled INTEGER NOT NULL DEFAULT 0 CHECK(attribution_enabled IN (0, 1)),
  level_hidden INTEGER NOT NULL DEFAULT 0 CHECK(level_hidden IN (0, 1)),
  seen_rank INTEGER NOT NULL DEFAULT 0 CHECK(seen_rank >= 0),
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX contributor_profiles_label ON contributor_profiles(label) WHERE label IS NOT NULL;
CREATE INDEX contributor_profiles_qq ON contributor_profiles(qq_id) WHERE qq_id IS NOT NULL;
CREATE INDEX contributor_profiles_attr_on ON contributor_profiles(account_id) WHERE attribution_enabled = 1;
CREATE INDEX contributor_profiles_level_hidden ON contributor_profiles(account_id) WHERE level_hidden = 1;

CREATE TABLE contributor_stats (
  label TEXT PRIMARY KEY CHECK(length(label) BETWEEN 1 AND 32),
  rank INTEGER NOT NULL DEFAULT 0 CHECK(rank >= 0),
  months INTEGER NOT NULL DEFAULT 0 CHECK(months >= 0),
  ranked_up_on TEXT,
  score REAL NOT NULL DEFAULT 0 CHECK(score >= 0),
  answer INTEGER NOT NULL DEFAULT 0 CHECK(answer >= 0),
  useful INTEGER NOT NULL DEFAULT 0 CHECK(useful >= 0),
  correction INTEGER NOT NULL DEFAULT 0 CHECK(correction >= 0),
  interview INTEGER NOT NULL DEFAULT 0 CHECK(interview >= 0),
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX contributor_stats_rank ON contributor_stats(rank, score DESC);

INSERT INTO contributor_profiles (
  account_id,
  qq_id,
  label,
  attribution_name,
  attribution_name_key,
  attribution_link,
  attribution_enabled,
  level_hidden,
  seen_rank,
  updated_at
)
SELECT
  ids.user_id,
  cl.qq_id,
  cl.label,
  a.name,
  CASE WHEN COALESCE(a.enabled, 0) = 1 THEN a.name_key ELSE NULL END,
  a.link,
  COALESCE(a.enabled, 0),
  COALESCE(ld.hidden, 0),
  COALESCE(ld.seen_rank, 0),
  COALESCE(
    NULLIF(max(COALESCE(a.updated_at, ''), COALESCE(ld.updated_at, ''), COALESCE(cl.updated_at, '')), ''),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  )
FROM (
  SELECT user_id FROM attributions
  UNION
  SELECT user_id FROM level_display
  UNION
  SELECT user_id FROM contributor_labels
) ids
LEFT JOIN attributions a ON a.user_id = ids.user_id
LEFT JOIN level_display ld ON ld.user_id = ids.user_id
LEFT JOIN contributor_labels cl ON cl.user_id = ids.user_id
WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = ids.user_id)
ON CONFLICT(account_id) DO NOTHING;

INSERT INTO contributor_stats (
  label,
  rank,
  months,
  ranked_up_on,
  score,
  answer,
  useful,
  correction,
  interview,
  updated_at
)
SELECT
  labels.label,
  COALESCE(cl.rank, 0),
  COALESCE(cl.months, 0),
  cl.ranked_up_on,
  max(0, COALESCE(cs.score, 0)),
  max(0, COALESCE(cs.answer, 0)),
  max(0, COALESCE(cs.useful, 0)),
  max(0, COALESCE(cs.correction, 0)),
  max(0, COALESCE(cs.interview, 0)),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (
  SELECT label FROM contributor_levels
  UNION
  SELECT label FROM contributor_scores
) labels
LEFT JOIN contributor_levels cl ON cl.label = labels.label
LEFT JOIN contributor_scores cs ON cs.label = labels.label
WHERE length(labels.label) BETWEEN 1 AND 32
ON CONFLICT(label) DO NOTHING;

INSERT INTO kv_state (namespace, key, value, updated_at)
SELECT
  'contributors',
  'thresholds',
  val,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (
  SELECT count(*) AS cnt, json_group_array(min_score ORDER BY rank) AS val
  FROM contributor_thresholds
)
WHERE cnt > 0
ON CONFLICT(namespace, key) DO NOTHING;
