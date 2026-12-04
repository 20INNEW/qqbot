-- #1008 Step 1: domain-scoped projection revisions replacing the 48 AFTER triggers from 0014 and 0072.
-- Legacy projection_revision table stays untouched until Step 2.

CREATE TABLE projection_revisions (
  domain TEXT PRIMARY KEY CHECK(length(domain) BETWEEN 1 AND 32),
  n INTEGER NOT NULL DEFAULT 0 CHECK(n >= 0),
  updated_at TEXT NOT NULL
) STRICT;

INSERT INTO projection_revisions (domain, n, updated_at)
SELECT domain, COALESCE((SELECT n FROM projection_revision WHERE id = 1), 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (
  SELECT 'messages' AS domain
  UNION ALL SELECT 'entries'
  UNION ALL SELECT 'topics'
  UNION ALL SELECT 'reports'
  UNION ALL SELECT 'meta'
)
WHERE 1
ON CONFLICT(domain) DO NOTHING;

DROP TRIGGER IF EXISTS public_messages_rev_i;
DROP TRIGGER IF EXISTS public_messages_rev_u;
DROP TRIGGER IF EXISTS public_messages_rev_d;
DROP TRIGGER IF EXISTS public_knowledge_rev_i;
DROP TRIGGER IF EXISTS public_knowledge_rev_u;
DROP TRIGGER IF EXISTS public_knowledge_rev_d;
DROP TRIGGER IF EXISTS public_sources_rev_i;
DROP TRIGGER IF EXISTS public_sources_rev_u;
DROP TRIGGER IF EXISTS public_sources_rev_d;
DROP TRIGGER IF EXISTS topic_folders_rev_i;
DROP TRIGGER IF EXISTS topic_folders_rev_u;
DROP TRIGGER IF EXISTS topic_folders_rev_d;
DROP TRIGGER IF EXISTS topic_assignments_rev_i;
DROP TRIGGER IF EXISTS topic_assignments_rev_u;
DROP TRIGGER IF EXISTS topic_assignments_rev_d;
DROP TRIGGER IF EXISTS public_turns_rev_i;
DROP TRIGGER IF EXISTS public_turns_rev_u;
DROP TRIGGER IF EXISTS public_turns_rev_d;
DROP TRIGGER IF EXISTS qa_codes_rev_i;
DROP TRIGGER IF EXISTS qa_codes_rev_u;
DROP TRIGGER IF EXISTS qa_codes_rev_d;
DROP TRIGGER IF EXISTS projection_meta_rev_i;
DROP TRIGGER IF EXISTS projection_meta_rev_u;
DROP TRIGGER IF EXISTS projection_meta_rev_d;
DROP TRIGGER IF EXISTS pseudonyms_rev_i;
DROP TRIGGER IF EXISTS pseudonyms_rev_u;
DROP TRIGGER IF EXISTS pseudonyms_rev_d;
DROP TRIGGER IF EXISTS member_nicks_rev_i;
DROP TRIGGER IF EXISTS member_nicks_rev_u;
DROP TRIGGER IF EXISTS member_nicks_rev_d;
DROP TRIGGER IF EXISTS review_candidates_rev_i;
DROP TRIGGER IF EXISTS review_candidates_rev_u;
DROP TRIGGER IF EXISTS review_candidates_rev_d;
DROP TRIGGER IF EXISTS entries_rev_i;
DROP TRIGGER IF EXISTS entries_rev_u;
DROP TRIGGER IF EXISTS entries_rev_d;
DROP TRIGGER IF EXISTS entry_sources_rev_i;
DROP TRIGGER IF EXISTS entry_sources_rev_u;
DROP TRIGGER IF EXISTS entry_sources_rev_d;
DROP TRIGGER IF EXISTS entry_related_rev_i;
DROP TRIGGER IF EXISTS entry_related_rev_u;
DROP TRIGGER IF EXISTS entry_related_rev_d;
DROP TRIGGER IF EXISTS entry_revisions_rev_i;
DROP TRIGGER IF EXISTS entry_revisions_rev_u;
DROP TRIGGER IF EXISTS entry_revisions_rev_d;
DROP TRIGGER IF EXISTS public_reports_rev_i;
DROP TRIGGER IF EXISTS public_reports_rev_u;
DROP TRIGGER IF EXISTS public_reports_rev_d;
