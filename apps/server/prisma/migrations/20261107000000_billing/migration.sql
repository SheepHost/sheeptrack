-- FR-ORG-14: self-serve billing through Stripe (subscription mirrored on the organization).
ALTER TABLE "plans" ADD COLUMN "stripe_price_id" TEXT, ADD COLUMN "monthly_price_cents" INTEGER;
CREATE UNIQUE INDEX "plans_stripe_price_id_key" ON "plans"("stripe_price_id");

ALTER TABLE "organizations"
  ADD COLUMN "stripe_customer_id" TEXT,
  ADD COLUMN "stripe_subscription_id" TEXT,
  ADD COLUMN "billing_status" TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN "current_period_end" TIMESTAMPTZ,
  ADD COLUMN "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "organizations_stripe_customer_id_key" ON "organizations"("stripe_customer_id");
CREATE UNIQUE INDEX "organizations_stripe_subscription_id_key" ON "organizations"("stripe_subscription_id");
