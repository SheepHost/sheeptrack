-- Extra usage paid with credit points: packs bought with Stripe Checkout, a ledger, and the conversion of usage beyond the quota.

ALTER TABLE "organizations" ADD COLUMN "credits_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "organizations" ADD COLUMN "credit_balance" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "organizations" ADD COLUMN "credit_alert" TEXT;

-- Operator settings, with defaults: three packs in euro and US dollar (1 point is about 1 cent), and the points per unit of extra usage.
ALTER TABLE "billing_settings" ADD COLUMN "credit_packs" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "billing_settings" ADD COLUMN "credit_rates" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "billing_settings" ADD COLUMN "credit_tax_behavior" TEXT NOT NULL DEFAULT 'exclusive';
UPDATE "billing_settings" SET
  "credit_packs" = '[{"id":"s","points":1000,"prices":{"eur":1000,"usd":1100}},{"id":"m","points":5500,"prices":{"eur":5000,"usd":5500}},{"id":"l","points":12000,"prices":{"eur":10000,"usd":11000}}]',
  "credit_rates" = '{"events_per_1000":5,"replay_session":2,"replay_100mb":10}';

CREATE TABLE "credit_purchases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "pack_id" TEXT NOT NULL,
    "points" BIGINT NOT NULL,
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'creating',
    "stripe_session_id" TEXT,
    "payment_intent" TEXT,
    "refunded_points" BIGINT NOT NULL DEFAULT 0,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paid_at" TIMESTAMPTZ,
    CONSTRAINT "credit_purchases_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "credit_purchases_points_check" CHECK ("points" > 0 AND "amount" > 0 AND "refunded_points" >= 0 AND "refunded_points" <= "points")
);
CREATE UNIQUE INDEX "credit_purchases_stripe_session_id_key" ON "credit_purchases"("stripe_session_id");
CREATE UNIQUE INDEX "credit_purchases_payment_intent_key" ON "credit_purchases"("payment_intent");
CREATE INDEX "credit_purchases_organization_id_created_at_idx" ON "credit_purchases"("organization_id", "created_at");
ALTER TABLE "credit_purchases" ADD CONSTRAINT "credit_purchases_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "credit_ledger" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "points" BIGINT NOT NULL,
    "balance_after" BIGINT NOT NULL,
    "purchase_id" UUID,
    "period" TEXT,
    "details" JSONB NOT NULL DEFAULT '{}',
    "actor" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "credit_ledger_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "credit_ledger_kind_check" CHECK ("kind" IN ('purchase', 'usage', 'refund', 'grant'))
);
CREATE INDEX "credit_ledger_organization_id_created_at_idx" ON "credit_ledger"("organization_id", "created_at");
-- A purchase is credited once, whatever the number of webhooks.
CREATE UNIQUE INDEX "credit_ledger_purchase_once" ON "credit_ledger"("purchase_id") WHERE "kind" = 'purchase';
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "credit_charges" (
    "organization_id" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "units" BIGINT NOT NULL DEFAULT 0,
    "points" BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT "credit_charges_pkey" PRIMARY KEY ("organization_id", "period", "metric")
);
ALTER TABLE "credit_charges" ADD CONSTRAINT "credit_charges_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same tenant isolation as the other tenant tables (20261020000100_tenancy); app-role grants come from the default privileges.
ALTER TABLE "credit_purchases" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "credit_purchases" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "credit_ledger" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "credit_ledger" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "credit_charges" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "credit_charges" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- The ledger is the history of the balance: the app adds rows, never changes or removes one (they go with the organization).
REVOKE UPDATE, DELETE, TRUNCATE ON "credit_ledger" FROM sheeptrack_app;
