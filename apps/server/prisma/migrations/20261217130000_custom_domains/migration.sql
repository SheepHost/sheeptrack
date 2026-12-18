-- `custom_domain` module: a customer subdomain (stats.customer.com, a CNAME to the instance) serving only the SDK and ingestion of one project.
CREATE TABLE "custom_domains" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID,
    "hostname" TEXT NOT NULL,
    "verification_token" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending_dns',
    "last_error" TEXT,
    "last_error_detail" TEXT,
    "verified_at" TIMESTAMPTZ,
    "activated_at" TIMESTAMPTZ,
    "dokploy_domain_id" TEXT,
    "last_checked_at" TIMESTAMPTZ,
    "next_check_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "module_lost_at" TIMESTAMPTZ,
    "removed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "custom_domains_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "custom_domains_status_check" CHECK ("status" IN ('pending_dns', 'waiting_operator', 'cert_pending', 'active', 'error', 'removed')),
    CONSTRAINT "custom_domains_hostname_check" CHECK ("hostname" = lower("hostname") AND length("hostname") BETWEEN 4 AND 253)
);

-- Deleting the organization takes its domains with it. Deleting the project keeps the row as a tombstone (project_id NULL) so the host
-- stays closed (404) while the proxy may still route it; the periodic job removes it from Dokploy.
ALTER TABLE "custom_domains" ADD CONSTRAINT "custom_domains_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "custom_domains" ADD CONSTRAINT "custom_domains_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "custom_domains_organization_id_idx" ON "custom_domains"("organization_id");
CREATE INDEX "custom_domains_project_id_idx" ON "custom_domains"("project_id");
CREATE INDEX "custom_domains_hostname_idx" ON "custom_domains"("hostname");
-- One live owner per host name, decided by DNS: only a verified row claims it, so registering someone else's name (never verified) blocks nobody.
CREATE UNIQUE INDEX "custom_domains_verified_hostname_key" ON "custom_domains"("hostname") WHERE "verified_at" IS NOT NULL AND "status" <> 'removed';
-- The same project cannot list a name twice (removed rows aside).
CREATE UNIQUE INDEX "custom_domains_project_hostname_key" ON "custom_domains"("project_id", "hostname") WHERE "status" <> 'removed';

-- Same tenant isolation as the other tenant tables (20261020000100_tenancy); app-role grants come from the default privileges.
ALTER TABLE "custom_domains" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "custom_domains" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Cross-organization read for the host routing (every request is matched on its Host header, before any organization is known), the
-- periodic DNS/TLS check and the operator's list. Read-only, no argument, bounded; never the verification tokens.
CREATE FUNCTION custom_domain_index()
RETURNS TABLE (
  id uuid, organization_id uuid, project_id uuid, hostname text, status text, last_error text, last_error_detail text,
  verified_at timestamptz, activated_at timestamptz, dokploy_domain_id text, next_check_at timestamptz, module_lost_at timestamptz,
  removed_at timestamptz, created_at timestamptz, organization_name text, project_name text
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT d.id, d.organization_id, d.project_id, d.hostname, d.status, d.last_error, d.last_error_detail, d.verified_at, d.activated_at,
         d.dokploy_domain_id, d.next_check_at, d.module_lost_at, d.removed_at, d.created_at, o.name, p.name
  FROM public.custom_domains d
  JOIN public.organizations o ON o.id = d.organization_id
  LEFT JOIN public.projects p ON p.id = d.project_id
  ORDER BY d.created_at
  LIMIT 50000
$$;

REVOKE ALL ON FUNCTION custom_domain_index() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION custom_domain_index() TO sheeptrack_app;
