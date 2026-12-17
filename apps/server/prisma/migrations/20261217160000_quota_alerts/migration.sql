-- Quota e-mails at 80 % and 100 % of a monthly quota, and the language the server writes them in.

-- fr | en, set by the dashboard from the user's language setting; null = en.
ALTER TABLE "users" ADD COLUMN "locale" TEXT;

-- One row per alert sent (or being sent): the primary key is the "once per month, quota, threshold and quota value" rule, and
-- inserting the row is the claim, so two instances never send the same alert.
CREATE TABLE "quota_alerts" (
    "organization_id" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "threshold" INTEGER NOT NULL,
    "quota" BIGINT NOT NULL,
    "claimed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ,
    CONSTRAINT "quota_alerts_pkey" PRIMARY KEY ("organization_id", "period", "metric", "threshold", "quota")
);

ALTER TABLE "quota_alerts" ADD CONSTRAINT "quota_alerts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same tenant isolation as the other tenant tables (20261020000100_tenancy); app-role grants come from the default privileges.
ALTER TABLE "quota_alerts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "quota_alerts" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
