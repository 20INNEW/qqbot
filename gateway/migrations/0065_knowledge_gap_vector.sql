-- #1203 (parent #1059): the weekly knowledge-gap board clusters by bge-m3 vectors and marks a topic the site already
-- covers. Three columns on knowledge_gap_weekly (0057), all with a default so rows written before this stay valid:
--   covered_by  the kind of site content that covers a retrieval topic: 'essence' (featured entry), 'entry', 'qa'
--               (public Q&A); '' for missing content, or when only a signal's own retrieved flag said so.
--   variants    how many distinct phrasings were merged into the topic (1 = nothing joined it).
--   cluster_by  'vector' when this row came from the vector run, 'keyword' for the alias table.
-- No text is added: topic and samples are still the redacted phrases of 0057. Additive: apply before deploying the Worker
-- that writes them. Schema only. Never edit an applied file.
ALTER TABLE knowledge_gap_weekly ADD COLUMN covered_by TEXT NOT NULL DEFAULT '' CHECK(covered_by IN ('', 'essence', 'entry', 'qa'));
ALTER TABLE knowledge_gap_weekly ADD COLUMN variants INTEGER NOT NULL DEFAULT 1 CHECK(variants >= 1);
ALTER TABLE knowledge_gap_weekly ADD COLUMN cluster_by TEXT NOT NULL DEFAULT 'keyword' CHECK(cluster_by IN ('keyword', 'vector'));
