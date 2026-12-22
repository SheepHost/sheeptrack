-- The operator audit log is append-only for the app role (no UPDATE, no DELETE since 20261207000000_operator_admin). Its entries are
-- kept one year: the retention job deletes older ones through this function, which refuses any cutoff less than 365 days ago, so the
-- app role still cannot erase recent operator actions.
CREATE OR REPLACE FUNCTION purge_operator_audit_log(p_cutoff timestamptz, p_batch integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE n integer;
BEGIN
  IF p_cutoff > now() - interval '365 days' THEN
    RAISE EXCEPTION 'operator audit entries are kept at least 365 days';
  END IF;
  DELETE FROM public.operator_audit_log WHERE id IN (
    SELECT id FROM public.operator_audit_log WHERE ts < p_cutoff ORDER BY ts LIMIT GREATEST(1, LEAST(p_batch, 10000)));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION purge_operator_audit_log(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_operator_audit_log(timestamptz, integer) TO sheeptrack_app;
