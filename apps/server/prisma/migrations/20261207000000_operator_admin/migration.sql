-- Operator administration: an instance-wide journal of what the operator changes, and a cross-organization usage read.

-- Not a tenant table (no row-level security): plans, billing and prices belong to no organization. Only the operator routes read it.
-- Append-only for the app role, like consent_logs.
CREATE TABLE "operator_audit_log" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "target" TEXT,
  -- Organization concerned, when there is one. No foreign key: the journal outlives a deleted organization.
  "organization_id" UUID,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "ts" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "operator_audit_log_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "operator_audit_log_ts_idx" ON "operator_audit_log"("ts" DESC);
CREATE INDEX "operator_audit_log_organization_id_ts_idx" ON "operator_audit_log"("organization_id", "ts" DESC);
REVOKE UPDATE, DELETE ON "operator_audit_log" FROM sheeptrack_app;

-- org_usage is protected by row-level security (one organization per transaction). The operator overview needs every organization at
-- once: this function, which runs as its owner, returns the counters of one period and nothing else. Called by operator routes only.
CREATE OR REPLACE FUNCTION operator_usage(p_period text)
RETURNS TABLE (organization_id uuid, metric text, value bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT u.organization_id, u.metric, u.value FROM public.org_usage u WHERE u.period = p_period
$$;
REVOKE ALL ON FUNCTION operator_usage(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operator_usage(text) TO sheeptrack_app;
