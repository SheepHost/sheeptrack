-- Durable per-project counters for the monthly replay session quota (FR-PRJ-09).
-- The quota used to be recomputed by counting rows of "sessions" on every new session, so a retention purge (or a client-supplied start time)
-- changed the answer. The counter is now bumped in the transaction that stores the first chunk of a session.
CREATE TABLE "project_usage" (
  "project_id"      UUID   NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "organization_id" UUID   NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  -- YYYY-MM (UTC)
  "period"          TEXT   NOT NULL,
  "metric"          TEXT   NOT NULL,
  "value"           BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY ("project_id", "period", "metric")
);

ALTER TABLE "project_usage" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "project_usage"
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Start the current month from what is stored today.
INSERT INTO "project_usage" ("project_id", "organization_id", "period", "metric", "value")
SELECT project_id, organization_id, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), 'replay_sessions', count(*)
FROM "sessions"
WHERE has_replay AND started_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
GROUP BY project_id, organization_id;
