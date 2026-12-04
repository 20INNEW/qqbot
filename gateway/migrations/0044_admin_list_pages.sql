-- #1082: admin lists page in SQL. Generated columns read the time and text out of the JSON
-- the writers already store, so existing rows are indexed with no backfill and old INSERT
-- statements keep working. VIRTUAL is the only kind ALTER TABLE can add. The indexes are what keep a page from
-- scanning review_candidates or public_reports.

ALTER TABLE review_candidates ADD COLUMN list_t TEXT AS (
  CASE kind
    WHEN 'message' THEN json_extract(payload, '$.t')
    ELSE json_extract(payload, '$.createdAt')
  END
);

ALTER TABLE review_candidates ADD COLUMN list_text TEXT AS (
  lower(CASE kind
    WHEN 'message' THEN coalesce(json_extract(payload, '$.text'), '')
    ELSE coalesce(json_extract(payload, '$.topic'), '') || char(10) || coalesce(json_extract(payload, '$.summary'), '')
  END)
);

CREATE INDEX review_candidates_kind_t ON review_candidates(kind, list_t DESC, id DESC);

ALTER TABLE public_reports ADD COLUMN list_text TEXT AS (
  lower(coalesce(json_extract(body, '$.content'), ''))
);

CREATE INDEX public_reports_date_id ON public_reports(date DESC, id DESC);
CREATE INDEX public_reports_kind_recent ON public_reports(kind, date DESC, id DESC);
