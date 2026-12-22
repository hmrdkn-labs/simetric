-- One alert when a machine goes silent (SPEC 11). Columns are only added: the Worker from before
-- this file keeps working on the new schema, so the migration can run before the deploy.
-- alert: 0 for a machine that never alerts. silent_since: the last sample's time when the
-- "has not reported" message went out; NULL: no open alert.
ALTER TABLE machines ADD COLUMN alert INTEGER NOT NULL DEFAULT 1;
ALTER TABLE machines ADD COLUMN silent_since INTEGER;
