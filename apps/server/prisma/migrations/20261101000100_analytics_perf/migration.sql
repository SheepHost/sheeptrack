-- NFR-05 (analytics < 2 s at 2.94 M events / 30 d, no ClickHouse). Additive: no existing table or column is altered.
-- 1. a covering index so name-filtered scans (trends, funnels, retention, lifecycle, stickiness) never touch the heap or the jsonb;
-- 2. pageview_facts: a narrow, trigger-maintained projection of $pageview / $screen events for paths and web analytics.

-- (1) Index-only scans. organization_id is included because the RLS policy filters on it: without it every row would need a heap visit.
-- (project_id, name, ts) serves the name-filtered analyses (trends, funnels, retention, ...); it replaces the plain events_project_id_name_ts_idx
-- (same leading columns, so every plan that used that one can use this one). (project_id, ts) serves the "any event" ones (lifecycle, stickiness).
-- On a big existing table build the per-partition indexes CONCURRENTLY first (docs/ops.md): CREATE INDEX on the parent adopts them.
CREATE INDEX IF NOT EXISTS "events_project_id_name_ts_cover_idx" ON "events" ("project_id", "name", "ts") INCLUDE ("organization_id", "distinct_id", "session_id", "environment");
CREATE INDEX IF NOT EXISTS "events_project_id_ts_cover_idx" ON "events" ("project_id", "ts") INCLUDE ("organization_id", "distinct_id", "environment");
DROP INDEX IF EXISTS "events_project_id_name_ts_idx";

-- URL helpers shared by the raw queries and the projection (plain string functions: a regex per row is too slow on millions of events).
-- Path part of an URL: no origin, query or fragment ('https://a/b?c#d' -> '/b').
CREATE OR REPLACE FUNCTION st_url_path(u text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT COALESCE(NULLIF(split_part(split_part(
    CASE WHEN strpos(u, '://') = 0 THEN u
         WHEN strpos(substr(u, strpos(u, '://') + 3), '/') = 0 THEN '/'
         ELSE substr(substr(u, strpos(u, '://') + 3), strpos(substr(u, strpos(u, '://') + 3), '/')) END, '#', 1), '?', 1), ''), '/')
$$;
-- Lower-case host of an URL ('https://A.b:8080/c' -> 'a.b'), NULL when absent.
CREATE OR REPLACE FUNCTION st_url_host(u text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN strpos(u, '://') > 0 THEN NULLIF(lower(split_part(split_part(split_part(split_part(substr(u, strpos(u, '://') + 3), '/', 1), '?', 1), '#', 1), ':', 1)), '') END
$$;

-- (2) One row per page view / screen view, with the properties web analytics and paths read already extracted.
-- Same key as events, same RLS. Kept in step with events by the triggers below, so it is always exactly what a scan of events would give.
CREATE TABLE "pageview_facts" (
    "project_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "ts" TIMESTAMPTZ NOT NULL,
    "id" UUID NOT NULL,
    "distinct_id" TEXT NOT NULL,
    "session_id" TEXT,
    "environment" TEXT NOT NULL,
    "app_version" TEXT,
    "path" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "campaign" TEXT,
    "country" TEXT,
    "browser" TEXT,
    "os" TEXT,
    "platform" TEXT,
    CONSTRAINT "pageview_facts_pkey" PRIMARY KEY ("project_id","ts","id")
);
ALTER TABLE "pageview_facts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pageview_facts" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- The projection of one event row, written once (trigger and rebuild use it).
CREATE OR REPLACE FUNCTION st_pageview_fact(e events) RETURNS pageview_facts LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT e.project_id, e.organization_id, e.ts, e.id, e.distinct_id, e.session_id, e.environment, e.props ->> 'app_version',
         st_url_path(COALESCE(e.props ->> 'url', e.props ->> 'screen', '')),
         COALESCE(NULLIF(e.props ->> 'utm_source', ''), st_url_host(e.props ->> 'referrer'), '(direct)'),
         NULLIF(e.props ->> 'utm_campaign', ''), NULLIF(e.props ->> 'country', ''), NULLIF(e.props ->> 'browser', ''),
         NULLIF(e.props ->> 'os', ''), NULLIF(e.props ->> 'platform', '')
$$;

-- Maintenance: statement triggers on the partitioned parent see every inserted / deleted row (ingestion, erase, retention DELETE, org purge).
-- They run with the caller's rights and RLS context, so the projection rows carry the same organization_id as the event.
CREATE OR REPLACE FUNCTION st_pageview_facts_ins() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO pageview_facts SELECT f.* FROM new_rows n CROSS JOIN LATERAL st_pageview_fact(n) f WHERE n.name IN ('$pageview', '$screen');
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION st_pageview_facts_del() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM pageview_facts f USING old_rows o WHERE f.project_id = o.project_id AND f.ts = o.ts AND f.id = o.id AND o.name IN ('$pageview', '$screen');
  RETURN NULL;
END $$;
CREATE TRIGGER pageview_facts_ins AFTER INSERT ON "events" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION st_pageview_facts_ins();
CREATE TRIGGER pageview_facts_del AFTER DELETE ON "events" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION st_pageview_facts_del();

-- Dropping an old monthly partition bypasses the triggers: drop_old_event_partitions() now clears the matching facts too.
CREATE OR REPLACE FUNCTION drop_old_event_partitions(cutoff timestamptz)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
  n int := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('sheeptrack.ensure_event_partitions'));
  FOR r IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'events'::regclass AND c.relname ~ '^events_[0-9]{6}$'
  LOOP
    IF (make_timestamp(substr(r.relname, 8, 4)::int, substr(r.relname, 12, 2)::int, 1, 0, 0, 0) + interval '1 month') AT TIME ZONE 'UTC' <= cutoff THEN
      EXECUTE format('DROP TABLE %I', r.relname);
      DELETE FROM pageview_facts WHERE ts < (make_timestamp(substr(r.relname, 8, 4)::int, substr(r.relname, 12, 2)::int, 1, 0, 0, 0) + interval '1 month') AT TIME ZONE 'UTC';
      n := n + 1;
    END IF;
  END LOOP;
  RETURN n;
END $$;

-- Rebuilds the projection of a project, or of all (repair tool run by the schema owner; also used below for existing data). Idempotent.
CREATE OR REPLACE FUNCTION rebuild_pageview_facts(p_project uuid DEFAULT NULL) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  DELETE FROM pageview_facts WHERE p_project IS NULL OR project_id = p_project;
  INSERT INTO pageview_facts SELECT f.* FROM events e CROSS JOIN LATERAL st_pageview_fact(e) f WHERE e.name IN ('$pageview', '$screen') AND (p_project IS NULL OR e.project_id = p_project);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION rebuild_pageview_facts(uuid) FROM PUBLIC;

-- Existing events (the triggers above only see what is written from now on).
SELECT rebuild_pageview_facts();
