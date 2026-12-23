-- Starter: a third sold plan of the hosted offer, between Free and Premium (fixed price, 5 projects, no paid module).
-- It stays out of the public catalog until the operator links a Stripe price to it.

ALTER TABLE "organizations"
  DROP CONSTRAINT "organizations_billing_plan_check",
  DROP CONSTRAINT "organizations_retained_plan_check",
  ADD CONSTRAINT "organizations_billing_plan_check" CHECK ("billing_plan" IN ('free', 'starter', 'premium', 'enterprise')),
  ADD CONSTRAINT "organizations_retained_plan_check" CHECK ("retained_plan" IS NULL OR "retained_plan" IN ('free', 'starter', 'premium', 'enterprise'));

-- 250 000 events, 500 replays, 5 GiB of replay storage per month. Tunable in this row (Administration > Billing).
-- The default carries the values: a row created later must never mean "unlimited" for this plan.
ALTER TABLE "billing_settings"
  ADD COLUMN "starter_limits" JSONB NOT NULL
    DEFAULT '{"events_per_month": 250000, "replay_sessions_per_month": 500, "replay_bytes_per_month": 5368709120}';

UPDATE "billing_products" SET "sort_order" = "sort_order" + 1 WHERE "key" IN ('premium', 'enterprise');
INSERT INTO "billing_products" ("key", "kind", "name", "description", "sort_order") VALUES
  ('starter', 'plan', 'Starter', 'Up to 5 projects and larger monthly quotas than Free, at a fixed price. No paid module.', 1);
