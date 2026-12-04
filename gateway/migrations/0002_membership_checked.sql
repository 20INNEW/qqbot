-- #324: the origin refreshes stale group memberships on a timer once logins happen at the edge.
-- Same as local migration step 11 in src/accounts/store.ts.

CREATE INDEX group_membership_checked ON group_membership(checked_at);
