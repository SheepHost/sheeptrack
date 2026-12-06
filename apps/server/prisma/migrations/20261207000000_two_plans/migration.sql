-- Two hosted plans (Premium, Enterprise) replace paid projects and à-la-carte modules.
-- The plan is mirrored from the Stripe subscription; allowances per plan live in billing_settings.

ALTER TABLE "organizations"
  ADD COLUMN "billing_plan" TEXT NOT NULL DEFAULT 'free',
  ADD COLUMN "billing_seats" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "retained_plan" TEXT,
  ADD COLUMN "retained_seats" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "organizations_billing_plan_check" CHECK ("billing_plan" IN ('free', 'premium', 'enterprise')),
  ADD CONSTRAINT "organizations_retained_plan_check" CHECK ("retained_plan" IS NULL OR "retained_plan" IN ('free', 'premium', 'enterprise'));

-- Data migration. An organization that pays today for projects or modules keeps what it has, without being charged differently
-- until it changes its subscription: it becomes Premium, or Enterprise when it bought sso or audit_log_advanced, with no seat cap
-- (billing_seats = 0). Its Stripe lines stay recognized (the legacy products below are only switched off for sale).
UPDATE "organizations" SET
  "billing_plan" = CASE WHEN "billing_modules" && ARRAY['sso', 'audit_log_advanced']::TEXT[] THEN 'enterprise' ELSE 'premium' END
WHERE "billing_status" IN ('active', 'trialing', 'past_due') AND ("paid_projects" > 0 OR cardinality("billing_modules") > 0);

UPDATE "organizations" SET
  "retained_plan" = CASE WHEN "retained_modules" && ARRAY['sso', 'audit_log_advanced']::TEXT[] THEN 'enterprise' ELSE 'premium' END
WHERE "retained_until" IS NOT NULL AND "retained_until" > now() AND ("retained_paid_projects" > 0 OR cardinality("retained_modules") > 0);

ALTER TABLE "organizations"
  DROP COLUMN "paid_projects",
  DROP COLUMN "billing_modules",
  DROP COLUMN "retained_paid_projects",
  DROP COLUMN "retained_modules";

ALTER TABLE "billing_settings"
  ADD COLUMN "premium_limits" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "enterprise_limits" JSONB NOT NULL DEFAULT '{}',
  DROP COLUMN "project_limits";
-- Premium: 1 M events, 2 000 replays, 20 GiB of replay storage per month. Enterprise: 5 M, 10 000, 100 GiB. Tunable in this row.
UPDATE "billing_settings" SET
  "premium_limits" = '{"events_per_month": 1000000, "replay_sessions_per_month": 2000, "replay_bytes_per_month": 21474836480}',
  "enterprise_limits" = '{"events_per_month": 5000000, "replay_sessions_per_month": 10000, "replay_bytes_per_month": 107374182400}'
WHERE "id" = 'default';

-- Products: the two plans are sold; project and module products stay (switched off) so that old subscriptions are still understood.
ALTER TABLE "billing_products" DROP CONSTRAINT "billing_products_kind_check";
ALTER TABLE "billing_products" ADD CONSTRAINT "billing_products_kind_check" CHECK ("kind" IN ('project', 'module', 'plan'));
UPDATE "billing_products" SET "active" = false WHERE "kind" IN ('project', 'module');
INSERT INTO "billing_products" ("key", "kind", "name", "description", "sort_order") VALUES
  ('premium', 'plan', 'Premium', 'Unlimited projects, AI replay summaries, extended replay retention and S3 export.', 1),
  ('enterprise', 'plan', 'Enterprise', 'Everything in Premium plus single sign-on and the advanced audit log. Billed per seat, minimum 3.', 2);
