-- Event explorer: filtering by session and listing an issue's occurrences no longer scan the project's events.
-- On the partitioned parent: Postgres creates the indexes on every partition, including future ones.
-- On a large database, build them per partition with CREATE INDEX CONCURRENTLY first (procedure in docs/ops.md).

-- Session filter of the explorer, and the session timeline (project, session, ts).
CREATE INDEX IF NOT EXISTS "events_project_id_session_id_ts_idx" ON "events" ("project_id", "session_id", "ts") WHERE "session_id" IS NOT NULL;

-- Occurrences of an issue: $error events of one fingerprint, newest first.
CREATE INDEX IF NOT EXISTS "events_error_fingerprint_idx" ON "events" ("project_id", (props ->> 'fingerprint'), "ts") WHERE "name" = '$error';

-- Issue list sorted by first occurrence (the other two sorts: last seen has an index, count changes with every occurrence).
CREATE INDEX IF NOT EXISTS "issues_project_id_first_seen_idx" ON "issues" ("project_id", "first_seen" DESC);
