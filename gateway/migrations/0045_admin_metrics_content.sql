-- #1089: indexes for the read-only admin metrics counts (content, review, reports, mail).
-- Counts of a whole small set walk the index named here; a period filter searches it.
-- Schema only: no data, no PRAGMA, no transaction. Never edit an applied file.
-- Backward compatible (indexes only): apply before deploying the code that reads them.
-- The entry and account indexes are also the next local migration step (src/entries/store.ts, src/accounts/store.ts).

CREATE INDEX entries_created ON entries(created_at);
CREATE INDEX entries_featured ON entries(created_at) WHERE featured = 1;
CREATE INDEX entry_pending_at ON entry_pending(at);
CREATE INDEX entry_nominations_nominated ON entry_nominations(nominated_at);
CREATE INDEX entry_nominations_open ON entry_nominations(nominated_at) WHERE decision IS NULL;

CREATE INDEX public_qa_asked ON public_qa(asked_on);
CREATE INDEX topic_nodes_created ON topic_nodes(created_at);
CREATE INDEX cloud_topic_assignments_updated ON cloud_topic_assignments(updated_at);
CREATE INDEX review_candidates_open ON review_candidates(kind) WHERE approved = 0;
CREATE INDEX dashboard_review_failures_quarantine ON dashboard_review_failures(quarantined_at) WHERE quarantined_at IS NOT NULL;
CREATE INDEX cloud_report_runs_from ON cloud_report_runs(from_day);
CREATE INDEX cloud_report_deliveries_updated ON cloud_report_deliveries(updated_at);
CREATE INDEX mail_subscriptions_updated ON mail_subscriptions(updated_at);
