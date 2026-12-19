-- `alerts` module: rules that watch a metric of a project and notify by e-mail, Slack or a signed webhook.
-- The flag on organizations lets the scheduler find the organizations to evaluate without reading every tenant's rules.
ALTER TABLE "organizations" ADD COLUMN "alerts_enabled" BOOLEAN NOT NULL DEFAULT false;

-- Language of the e-mails a person receives from the product (fr | en); null = English. The dashboard sends it when the person picks a language.
ALTER TABLE "users" ADD COLUMN "language" TEXT;
ALTER TABLE "users" ADD CONSTRAINT "users_language_check" CHECK ("language" IS NULL OR "language" IN ('fr', 'en'));

CREATE TABLE "alert_rules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "event_name" TEXT,
    "url_contains" TEXT,
    "environment" TEXT,
    "funnel" JSONB,
    "condition" TEXT NOT NULL,
    "threshold" DOUBLE PRECISION NOT NULL,
    "window" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "email_user_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "slack_url_enc" TEXT,
    "slack_hint" TEXT,
    "webhook_url_enc" TEXT,
    "webhook_hint" TEXT,
    "webhook_secret_enc" TEXT,
    "state" TEXT NOT NULL DEFAULT 'unknown',
    "state_since" TIMESTAMPTZ,
    "last_value" DOUBLE PRECISION,
    "last_previous" DOUBLE PRECISION,
    "last_evaluated_at" TIMESTAMPTZ,
    "last_eval_error" TEXT,
    "channel_status" JSONB NOT NULL DEFAULT '{}',
    "pending_notice" JSONB,
    "rev" INTEGER NOT NULL DEFAULT 0,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "alert_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "alert_rules_metric_check" CHECK ("metric" IN ('event_count', 'pageviews', 'js_errors', 'unique_visitors', 'funnel_conversion')),
    CONSTRAINT "alert_rules_condition_check" CHECK ("condition" IN ('above', 'below', 'drop_pct', 'rise_pct')),
    CONSTRAINT "alert_rules_window_check" CHECK ("window" IN ('hour', 'day')),
    CONSTRAINT "alert_rules_state_check" CHECK ("state" IN ('unknown', 'ok', 'firing'))
);

CREATE INDEX "alert_rules_project_id_created_at_idx" ON "alert_rules"("project_id", "created_at");
CREATE INDEX "alert_rules_organization_id_enabled_idx" ON "alert_rules"("organization_id", "enabled");

-- Deleting the project or the organization takes the rules (and their encrypted URLs and secrets) with it.
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same tenant isolation as the other tenant tables (20261020000100_tenancy); app-role grants come from the default privileges.
ALTER TABLE "alert_rules" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "alert_rules" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
