-- #1088: admin user metrics count account_events by type and time. (user_id, at) cannot serve that
-- range. CREATE INDEX only; code that does not know this index keeps working.
CREATE INDEX account_events_type_at ON account_events(type, at);
