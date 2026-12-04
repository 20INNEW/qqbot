-- Revision of the materialized projection, for the Worker's isolate cache (#335).
-- Every write to a table the dashboard route groups read bumps n, whoever writes: the copy script,
-- origin sync through /api/internal/entries-sql, or the Worker's own review and entry routes.
-- The Worker rereads the whole tables only when n changes.
-- Apply after 0013. The row appears with the first write. Until then, and without this table, the Worker
-- falls back to a short TTL. Migrations hold no data, so there is no seed row here.

CREATE TABLE projection_revision (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  n INTEGER NOT NULL
) STRICT;

-- A standalone discussion is a message no turn names, as question or as answer. Look it up by key.
CREATE INDEX public_turns_answer ON public_turns(answer_id);

CREATE TRIGGER public_messages_rev_i AFTER INSERT ON public_messages BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_messages_rev_u AFTER UPDATE ON public_messages BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_messages_rev_d AFTER DELETE ON public_messages BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_knowledge_rev_i AFTER INSERT ON public_knowledge BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_knowledge_rev_u AFTER UPDATE ON public_knowledge BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_knowledge_rev_d AFTER DELETE ON public_knowledge BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_sources_rev_i AFTER INSERT ON public_sources BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_sources_rev_u AFTER UPDATE ON public_sources BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_sources_rev_d AFTER DELETE ON public_sources BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER topic_folders_rev_i AFTER INSERT ON topic_folders BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER topic_folders_rev_u AFTER UPDATE ON topic_folders BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER topic_folders_rev_d AFTER DELETE ON topic_folders BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER topic_assignments_rev_i AFTER INSERT ON topic_assignments BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER topic_assignments_rev_u AFTER UPDATE ON topic_assignments BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER topic_assignments_rev_d AFTER DELETE ON topic_assignments BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_turns_rev_i AFTER INSERT ON public_turns BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_turns_rev_u AFTER UPDATE ON public_turns BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER public_turns_rev_d AFTER DELETE ON public_turns BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER qa_codes_rev_i AFTER INSERT ON qa_codes BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER qa_codes_rev_u AFTER UPDATE ON qa_codes BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER qa_codes_rev_d AFTER DELETE ON qa_codes BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER projection_meta_rev_i AFTER INSERT ON projection_meta BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER projection_meta_rev_u AFTER UPDATE ON projection_meta BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER projection_meta_rev_d AFTER DELETE ON projection_meta BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER pseudonyms_rev_i AFTER INSERT ON pseudonyms BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER pseudonyms_rev_u AFTER UPDATE ON pseudonyms BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER pseudonyms_rev_d AFTER DELETE ON pseudonyms BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER member_nicks_rev_i AFTER INSERT ON member_nicks BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER member_nicks_rev_u AFTER UPDATE ON member_nicks BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER member_nicks_rev_d AFTER DELETE ON member_nicks BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER review_candidates_rev_i AFTER INSERT ON review_candidates BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER review_candidates_rev_u AFTER UPDATE ON review_candidates BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER review_candidates_rev_d AFTER DELETE ON review_candidates BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER entries_rev_i AFTER INSERT ON entries BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER entries_rev_u AFTER UPDATE ON entries BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER entries_rev_d AFTER DELETE ON entries BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER entry_sources_rev_i AFTER INSERT ON entry_sources BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER entry_sources_rev_u AFTER UPDATE ON entry_sources BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER entry_sources_rev_d AFTER DELETE ON entry_sources BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER entry_related_rev_i AFTER INSERT ON entry_related BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER entry_related_rev_u AFTER UPDATE ON entry_related BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER entry_related_rev_d AFTER DELETE ON entry_related BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER entry_revisions_rev_i AFTER INSERT ON entry_revisions BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER entry_revisions_rev_u AFTER UPDATE ON entry_revisions BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
CREATE TRIGGER entry_revisions_rev_d AFTER DELETE ON entry_revisions BEGIN INSERT INTO projection_revision(id, n) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1; END;
