-- `s3_export` module: daily event files sent to the organization's own S3 bucket.
-- The flag on organizations lets the scheduler find the organizations to export without reading every tenant's settings.
ALTER TABLE "organizations" ADD COLUMN "s3_export_enabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "s3_export_configs" (
    "organization_id" UUID NOT NULL,
    "endpoint" TEXT,
    "region" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "prefix" TEXT NOT NULL DEFAULT '',
    "credentials_enc" TEXT NOT NULL,
    "access_key_hint" TEXT NOT NULL,
    "include_sessions" BOOLEAN NOT NULL DEFAULT false,
    "start_date" DATE NOT NULL,
    "cursor_date" DATE,
    "last_run_at" TIMESTAMPTZ,
    "last_success_at" TIMESTAMPTZ,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "s3_export_configs_pkey" PRIMARY KEY ("organization_id")
);

-- Deleting the organization takes the settings and the encrypted credentials with it.
ALTER TABLE "s3_export_configs" ADD CONSTRAINT "s3_export_configs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same tenant isolation as the other tenant tables (20261020000100_tenancy); app-role grants come from the default privileges.
ALTER TABLE "s3_export_configs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "s3_export_configs" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
