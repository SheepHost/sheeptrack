-- `scheduled_reports`: people outside the organization as recipients of a schedule (#198). Admins add an e-mail address; the person
-- confirms through a link sent to it before any report goes out, and can unsubscribe at any time. They have no account and no role:
-- their report leaves out every widget that shows personal data.

CREATE TABLE "report_external_recipients" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "schedule_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    -- Lower case, one plain address (checked by the server: no name part, no comma, no control character).
    "email" TEXT NOT NULL,
    -- Language of the mails, the inviting admin's when the address was added.
    "language" TEXT NOT NULL DEFAULT 'en',
    -- pending: confirmation mail sent, nothing else goes out; confirmed: gets the reports; unsubscribed: only a new confirmation brings them back.
    "state" TEXT NOT NULL DEFAULT 'pending',
    -- sha256 of the confirmation token (single purpose, expires). Kept after use so a second click finds the row; useless once not pending.
    "token_hash" TEXT,
    "token_expires_at" TIMESTAMPTZ,
    -- Last confirmation mail: the resend delay counts from it.
    "invited_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "invited_by" UUID,
    "confirmed_at" TIMESTAMPTZ,
    "unsubscribed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "report_external_recipients_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "report_external_recipients_state_check" CHECK ("state" IN ('pending', 'confirmed', 'unsubscribed')),
    CONSTRAINT "report_external_recipients_language_check" CHECK ("language" IN ('en', 'fr')),
    CONSTRAINT "report_external_recipients_email_check" CHECK ("email" = lower("email") AND length("email") <= 254)
);
CREATE UNIQUE INDEX "report_external_recipients_schedule_email_key" ON "report_external_recipients"("schedule_id", "email");
CREATE UNIQUE INDEX "report_external_recipients_token_hash_key" ON "report_external_recipients"("token_hash");
CREATE INDEX "report_external_recipients_organization_id_idx" ON "report_external_recipients"("organization_id");

-- Every confirmation mail sent, kept 30 days: the caps per organization and per address count these, so removing an address and
-- adding it again does not give a fresh allowance (it would otherwise be a way to mail a stranger again and again).
CREATE TABLE "report_external_invites" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "sent_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "report_external_invites_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "report_external_invites_org_sent_idx" ON "report_external_invites"("organization_id", "sent_at");

-- Same role as report_deliveries, keyed on the external recipient: one row per (schedule, slot, recipient) so nobody gets a slot twice.
CREATE TABLE "report_external_deliveries" (
    "schedule_id" UUID NOT NULL,
    "slot" TIMESTAMPTZ NOT NULL,
    "recipient_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "report_external_deliveries_pkey" PRIMARY KEY ("schedule_id", "slot", "recipient_id"),
    CONSTRAINT "report_external_deliveries_state_check" CHECK ("state" IN ('pending', 'sent', 'failed'))
);
CREATE INDEX "report_external_deliveries_slot_idx" ON "report_external_deliveries"("slot");

-- Deleting the schedule (and so its dashboard, project or organization) deletes its external recipients and their deliveries.
ALTER TABLE "report_external_recipients" ADD CONSTRAINT "report_external_recipients_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "report_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "report_external_recipients" ADD CONSTRAINT "report_external_recipients_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "report_external_recipients" ADD CONSTRAINT "report_external_recipients_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "report_external_invites" ADD CONSTRAINT "report_external_invites_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "report_external_deliveries" ADD CONSTRAINT "report_external_deliveries_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "report_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "report_external_deliveries" ADD CONSTRAINT "report_external_deliveries_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "report_external_recipients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "report_external_recipients" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_external_recipients" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "report_external_invites" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_external_invites" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "report_external_deliveries" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_external_deliveries" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
