-- Product features: scheduled / dependent flags (FR-FLG-13), issue versions (FR-DBG-02).

ALTER TABLE "feature_flags"
  ADD COLUMN "schedule_on" timestamptz,
  ADD COLUMN "schedule_off" timestamptz,
  -- key of another flag of the same project + environment: this flag is only active while that one is
  ADD COLUMN "depends_on" text;

ALTER TABLE "issues"
  ADD COLUMN "last_version" text,
  ADD COLUMN "versions" text[] NOT NULL DEFAULT '{}',
  -- version the issue was marked resolved in: only a newer version reopens it
  ADD COLUMN "resolved_version" text;

-- True when version a is strictly newer than b (numeric dotted parts, any suffix ignored: 1.10.0 > 1.9.3).
CREATE OR REPLACE FUNCTION st_version_gt(a text, b text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(
    (SELECT array_agg(COALESCE(NULLIF(x, ''), '0')::bigint) FROM unnest(string_to_array(regexp_replace(split_part(a, '-', 1), '[^0-9.]', '', 'g'), '.')) x)
    >
    (SELECT array_agg(COALESCE(NULLIF(x, ''), '0')::bigint) FROM unnest(string_to_array(regexp_replace(split_part(b, '-', 1), '[^0-9.]', '', 'g'), '.')) x),
    false)
$$;

-- Flags whose schedule is due, across organizations (RLS would hide them from the minute job, which has no org
-- context). SECURITY DEFINER like ensure_event_partitions: only ids come out, the job then works per org.
CREATE OR REPLACE FUNCTION due_flag_schedules()
RETURNS TABLE (organization_id uuid, flag_id uuid) LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT organization_id, id FROM feature_flags
  WHERE (schedule_on IS NOT NULL AND schedule_on <= now()) OR (schedule_off IS NOT NULL AND schedule_off <= now())
  LIMIT 1000
$$;

REVOKE ALL ON FUNCTION due_flag_schedules() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_flag_schedules() TO sheeptrack_app;
