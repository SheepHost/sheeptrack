-- Live feed (FR-ANA-02): events are polled by arrival order, not by client timestamp.
-- On the partitioned parent: Postgres creates the index on every partition, including future ones.
CREATE INDEX IF NOT EXISTS "events_project_id_received_at_idx" ON "events" ("project_id", "received_at");
