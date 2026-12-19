-- Opt-outs of the scheduled reports, kept per dashboard: a person who unsubscribed is not subscribed again by removing and adding them to a
-- schedule, or by creating another schedule. They subscribe again by ticking their own box when they create a schedule.
CREATE TABLE "report_optouts" (
    "dashboard_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "report_optouts_pkey" PRIMARY KEY ("dashboard_id", "user_id")
);

CREATE INDEX "report_optouts_user_id_idx" ON "report_optouts"("user_id");
CREATE INDEX "report_optouts_organization_id_idx" ON "report_optouts"("organization_id");

ALTER TABLE "report_optouts" ADD CONSTRAINT "report_optouts_dashboard_id_fkey" FOREIGN KEY ("dashboard_id") REFERENCES "dashboards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "report_optouts" ADD CONSTRAINT "report_optouts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "report_optouts" ADD CONSTRAINT "report_optouts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "report_optouts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_optouts" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
