-- Interview submissions and SOA registrations on the site D1 (#540, #366 step 3).
-- Local files keep their own table names; the copy script maps them onto these.
-- test/forms-d1.ts checks the indexes the reads use. Never edit an applied file: append the next number.
-- Schema only: no data, no PRAGMA, no transaction.

CREATE TABLE interview_submissions (
  id TEXT PRIMARY KEY,
  request TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL,
  owner INTEGER NOT NULL,
  raw TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','published','hidden','withdrawn')),
  reason TEXT NOT NULL,
  created INTEGER NOT NULL,
  public TEXT
) STRICT;
CREATE INDEX interview_submissions_owner ON interview_submissions(owner, created);
CREATE INDEX interview_submissions_scope ON interview_submissions(scope, owner, created);
CREATE INDEX interview_submissions_state ON interview_submissions(state, created);

CREATE TABLE interview_review_leases (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  deadline INTEGER NOT NULL
) STRICT;

CREATE TABLE soa_registrations (
  id TEXT PRIMARY KEY,
  userId INTEGER NOT NULL UNIQUE CHECK(userId > 0),
  sourceGroup INTEGER CHECK(sourceGroup > 0),
  repo TEXT NOT NULL UNIQUE,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  ruleVersion TEXT NOT NULL
) STRICT;
CREATE INDEX soa_registrations_created ON soa_registrations(createdAt, id);

CREATE TABLE soa_audit (
  seq INTEGER PRIMARY KEY,
  registrationId TEXT NOT NULL,
  snapshot TEXT NOT NULL
) STRICT;
CREATE INDEX soa_audit_registration ON soa_audit(registrationId);
