-- Database grants review (December 2026). Role attributes, role memberships and database-level privileges are not part of a dump and
-- are re-applied by scripts/migrate.mjs at every start; this migration fixes what lives on the schema objects.

-- 1. SECURITY DEFINER functions run as their owner (the migration role, a superuser in the shipped compose files). With
-- `search_path = public` the caller's temporary objects are still looked up first: pg_temp is searched before the path unless it is
-- listed. The app role could put a temporary view named feature_flags in front of the real table and have due_flag_schedules() run its
-- own code as the owner. pg_temp now comes last, and the app role loses TEMPORARY on the database (scripts/migrate.mjs).
-- ensure_event_partitions and drop_old_event_partitions are redefined below; operator_usage already lists pg_temp last.
ALTER FUNCTION due_flag_schedules() SET search_path = public, pg_temp;

-- 2. The two partition functions are DDL run as the owner on behalf of the app role: their arguments are now bounded to what the
-- application asks for. The app calls ensure_event_partitions(0, 3), and drop_old_event_partitions(now - longest retention); the
-- function now clamps the cutoff to that bound itself, so 'infinity' or "yesterday" no longer drop months a project still keeps.
CREATE OR REPLACE FUNCTION ensure_event_partitions(months_back int DEFAULT 1, months_ahead int DEFAULT 3)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  m timestamptz;
  part text;
BEGIN
  IF months_back IS NULL OR months_ahead IS NULL OR months_back NOT BETWEEN 0 AND 12 OR months_ahead NOT BETWEEN 0 AND 12 THEN
    RAISE EXCEPTION 'ensure_event_partitions: months_back and months_ahead must be between 0 and 12' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('sheeptrack.ensure_event_partitions'));
  IF to_regclass('public.events_default') IS NULL THEN
    -- Catches out-of-range client timestamps (old offline queues). Future ts are clamped at ingestion, so new
    -- monthly partitions never overlap rows already in the default partition.
    CREATE TABLE public.events_default PARTITION OF public.events DEFAULT;
    REVOKE ALL ON public.events_default FROM sheeptrack_app;
  END IF;
  FOR i IN -months_back..months_ahead LOOP
    m := date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + make_interval(months => i);
    part := 'events_' || to_char(m AT TIME ZONE 'UTC', 'YYYYMM');
    IF to_regclass('public.' || quote_ident(part)) IS NULL THEN
      EXECUTE format('CREATE TABLE public.%I PARTITION OF public.events FOR VALUES FROM (%L) TO (%L)', part, m, m + interval '1 month');
      -- Partitions are reached through the parent only, where the RLS policy applies.
      EXECUTE format('REVOKE ALL ON public.%I FROM sheeptrack_app', part);
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION drop_old_event_partitions(cutoff timestamptz)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r record;
  n int := 0;
BEGIN
  IF cutoff IS NULL OR NOT isfinite(cutoff) THEN
    RAISE EXCEPTION 'drop_old_event_partitions: the cutoff must be a finite timestamp' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('sheeptrack.ensure_event_partitions'));
  -- Never later than the longest retention of any project, read here rather than trusted from the caller. The app sends the same bound
  -- from its own clock; taking the earlier of the two means a few ms of clock drift between the app and the database cannot make the
  -- call fail, and a caller cannot drop a month that a project still keeps. 395 days is the column default (no project yet).
  cutoff := LEAST(cutoff, now() - make_interval(days => (SELECT coalesce(max(p.retention_events_days), 395) FROM public.projects p)));
  FOR r IN
    SELECT c.relname FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'public.events'::regclass AND c.relname ~ '^events_[0-9]{6}$'
  LOOP
    IF (make_timestamp(substr(r.relname, 8, 4)::int, substr(r.relname, 12, 2)::int, 1, 0, 0, 0) + interval '1 month') AT TIME ZONE 'UTC' <= cutoff THEN
      EXECUTE format('DROP TABLE public.%I', r.relname);
      DELETE FROM public.pageview_facts WHERE ts < (make_timestamp(substr(r.relname, 8, 4)::int, substr(r.relname, 12, 2)::int, 1, 0, 0, 0) + interval '1 month') AT TIME ZONE 'UTC';
      n := n + 1;
    END IF;
  END LOOP;
  RETURN n;
END $$;

-- 3. Functions: PostgreSQL lets every role (PUBLIC) execute a new function. The SECURITY DEFINER ones were revoked one by one; now no
-- function of the schema is executable by PUBLIC, the app role gets the ones it calls, and functions created by later migrations start
-- with no EXECUTE for anyone (a global default: per-schema defaults cannot take away what PUBLIC gets). A new function therefore needs
-- an explicit GRANT EXECUTE ... TO sheeptrack_app; a missing one fails loudly in the tests instead of opening a function to every role.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
-- Called by the app's queries, its expression indexes and the pageview_facts triggers (trigger functions need no EXECUTE to fire).
GRANT EXECUTE ON FUNCTION st_version_gt(text, text), st_url_path(text), st_url_host(text), st_pageview_fact(events) TO sheeptrack_app;
-- Unchanged: ensure_event_partitions, drop_old_event_partitions, due_flag_schedules and operator_usage keep their EXECUTE grant to the app
-- role (CREATE OR REPLACE keeps the grants). rebuild_pageview_facts stays a repair tool for the owner only.

-- 4. Append-only journals: the app writes a row and never edits it (like consent_logs and operator_audit_log). DELETE stays for the
-- retention purges.
REVOKE UPDATE ON "audit_log", "feature_flag_history" FROM sheeptrack_app;

-- Not done on purpose: FORCE ROW LEVEL SECURITY. The app role does not own the tables, so RLS already applies to it; FORCE only adds the
-- owner, whose code (the SECURITY DEFINER functions above, backfills in migrations) is meant to see every organization.
