-- Tenancy: non-owner app role, grants, Row-Level Security (FR-ORG-03, SEC-19) and monthly event partitions.

-- App role. It does not own the tables, so RLS applies to it. Its password is set from DATABASE_URL by
-- scripts/migrate.mjs (never stored in a migration).
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'sheeptrack_app') THEN
    CREATE ROLE sheeptrack_app LOGIN;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO sheeptrack_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sheeptrack_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO sheeptrack_app;
-- Tables created by later migrations (same owner) are granted automatically; they still need their own RLS policy.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sheeptrack_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO sheeptrack_app;
REVOKE ALL ON "_prisma_migrations" FROM sheeptrack_app;
-- Proof of consent is append-only (SEC-18); DELETE stays for retention purges.
REVOKE UPDATE ON "consent_logs" FROM sheeptrack_app;

-- RLS: a row is visible/writable only when app.org_id (set per transaction by withOrg) matches.
-- No context => NULL => no row. NULLIF because a reset custom GUC reads as '' rather than NULL.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'audit_log', 'org_usage', 'persons', 'events', 'sessions', 'replay_chunks', 'issues', 'sourcemaps',
    'dashboards', 'feature_flags', 'feature_flag_history', 'experiments', 'cohorts', 'cohort_members',
    'identity_links', 'heatmap_aggregates', 'annotations', 'consent_configs', 'consent_logs'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid) '
      'WITH CHECK (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;

-- Monthly partitions of events (UTC months). Runs as owner; partitions are revoked from the app role so they
-- can only be reached through the parent table, where the RLS policy applies.
CREATE OR REPLACE FUNCTION ensure_event_partitions(months_back int DEFAULT 1, months_ahead int DEFAULT 3)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  m timestamptz;
  part text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('sheeptrack.ensure_event_partitions'));
  IF to_regclass('events_default') IS NULL THEN
    -- Catches out-of-range client timestamps (old offline queues). Future ts are clamped at ingestion, so new
    -- monthly partitions never overlap rows already in the default partition.
    CREATE TABLE events_default PARTITION OF events DEFAULT;
    REVOKE ALL ON events_default FROM sheeptrack_app;
  END IF;
  FOR i IN -months_back..months_ahead LOOP
    m := date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + make_interval(months => i);
    part := 'events_' || to_char(m AT TIME ZONE 'UTC', 'YYYYMM');
    IF to_regclass(part) IS NULL THEN
      EXECUTE format('CREATE TABLE %I PARTITION OF events FOR VALUES FROM (%L) TO (%L)', part, m, m + interval '1 month');
      EXECUTE format('REVOKE ALL ON %I FROM sheeptrack_app', part);
    END IF;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION ensure_event_partitions(int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ensure_event_partitions(int, int) TO sheeptrack_app;

SELECT ensure_event_partitions(1, 3);
