-- `scheduled_reports` module: a dashboard sent by e-mail on a weekly or monthly schedule.
-- Recipients are members of the organization (picked in the dashboard, never free e-mail addresses), each of them can unsubscribe.

-- Language of the e-mails an account receives (the dashboard sends its language setting); null = English.
ALTER TABLE "users" ADD COLUMN "locale" TEXT;
ALTER TABLE "users" ADD CONSTRAINT "users_locale_check" CHECK ("locale" IN ('fr', 'en'));

CREATE TABLE "report_schedules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "dashboard_id" UUID NOT NULL,
    -- weekly: every `weekday` (1 = Monday ... 7 = Sunday) at `hour`; monthly: the 1st of the month at `hour`; always in `time_zone`.
    "frequency" TEXT NOT NULL,
    "weekday" SMALLINT,
    "hour" SMALLINT NOT NULL,
    "time_zone" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    -- The slot that is due next. It moves forward when every recipient of the slot has been handled, never backwards.
    "next_run_at" TIMESTAMPTZ NOT NULL,
    "last_attempt_at" TIMESTAMPTZ,
    "last_sent_at" TIMESTAMPTZ,
    -- Short reason code of the last failure (module_required, missed, send_failed, no_recipients, dashboard_empty), null after a success
    "last_error" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "report_schedules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "report_schedules_frequency_check" CHECK ("frequency" IN ('weekly', 'monthly')),
    CONSTRAINT "report_schedules_hour_check" CHECK ("hour" BETWEEN 0 AND 23),
    CONSTRAINT "report_schedules_weekday_check" CHECK (("frequency" = 'weekly' AND "weekday" BETWEEN 1 AND 7) OR ("frequency" = 'monthly' AND "weekday" IS NULL))
);

CREATE TABLE "report_recipients" (
    "schedule_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "unsubscribed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "report_recipients_pkey" PRIMARY KEY ("schedule_id", "user_id")
);

-- One row per (schedule, slot, recipient): the unique key is what keeps two instances, or a restart in the middle of a run, from
-- sending the same report twice. A row is claimed (pending) before the mail goes out and closed (sent / failed) after.
CREATE TABLE "report_deliveries" (
    "schedule_id" UUID NOT NULL,
    "slot" TIMESTAMPTZ NOT NULL,
    "user_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "report_deliveries_pkey" PRIMARY KEY ("schedule_id", "slot", "user_id"),
    CONSTRAINT "report_deliveries_state_check" CHECK ("state" IN ('pending', 'sent', 'failed'))
);

CREATE INDEX "report_schedules_dashboard_id_idx" ON "report_schedules"("dashboard_id");
CREATE INDEX "report_schedules_organization_id_idx" ON "report_schedules"("organization_id");
CREATE INDEX "report_schedules_due_idx" ON "report_schedules"("next_run_at") WHERE "enabled";
CREATE INDEX "report_recipients_user_id_idx" ON "report_recipients"("user_id");
CREATE INDEX "report_deliveries_slot_idx" ON "report_deliveries"("slot");

ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Deleting the dashboard deletes its schedules.
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_dashboard_id_fkey" FOREIGN KEY ("dashboard_id") REFERENCES "dashboards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "report_recipients" ADD CONSTRAINT "report_recipients_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "report_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "report_recipients" ADD CONSTRAINT "report_recipients_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "report_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same tenant isolation as the other tenant tables (20261020000100_tenancy); app-role grants come from the default privileges.
ALTER TABLE "report_schedules" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_schedules" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "report_recipients" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_recipients" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "report_deliveries" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_deliveries" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Schedules that are due, across organizations (RLS would hide them from the job, which has no organization context). SECURITY DEFINER like
-- due_flag_schedules: only ids come out, the job then works per organization. Organizations that are suspended or being deleted are left out.
CREATE OR REPLACE FUNCTION due_report_schedules(max_rows int DEFAULT 200, as_of timestamptz DEFAULT now())
RETURNS TABLE (organization_id uuid, schedule_id uuid) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.organization_id, s.id FROM report_schedules s JOIN organizations o ON o.id = s.organization_id
  WHERE s.enabled AND s.next_run_at <= as_of AND o.status = 'active' AND o.deletion_requested_at IS NULL
  ORDER BY s.next_run_at
  LIMIT LEAST(GREATEST(max_rows, 1), 1000)
$$;

REVOKE ALL ON FUNCTION due_report_schedules(int, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_report_schedules(int, timestamptz) TO sheeptrack_app;
