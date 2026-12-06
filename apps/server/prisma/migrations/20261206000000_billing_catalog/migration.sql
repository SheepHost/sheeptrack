-- Billing per project and premium modules: catalog, tunable allowances, per-organization entitlements mirrored from Stripe.
ALTER TABLE "organizations"
  ADD COLUMN "paid_projects" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "billing_modules" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "billing_currency" TEXT,
  ADD COLUMN "retained_paid_projects" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "retained_modules" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "retained_until" TIMESTAMPTZ;

CREATE TABLE "billing_settings" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "default_currency" TEXT NOT NULL DEFAULT 'eur',
  "free_limits" JSONB NOT NULL DEFAULT '{}',
  "project_limits" JSONB NOT NULL DEFAULT '{}',
  CONSTRAINT "billing_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_settings_single_row" CHECK ("id" = 'default')
);
INSERT INTO "billing_settings" ("id", "default_currency", "free_limits", "project_limits") VALUES (
  'default', 'eur',
  '{"events_per_month": 50000, "replay_sessions_per_month": 100, "replay_bytes_per_month": 524288000}',
  '{"events_per_month": 200000, "replay_sessions_per_month": 500, "replay_bytes_per_month": 2147483648}'
);

CREATE TABLE "billing_products" (
  "key" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "active" BOOLEAN NOT NULL DEFAULT true,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "billing_products_pkey" PRIMARY KEY ("key"),
  CONSTRAINT "billing_products_kind_check" CHECK ("kind" IN ('project', 'module'))
);
INSERT INTO "billing_products" ("key", "kind", "name", "description", "sort_order") VALUES
  ('project', 'project', 'Additional project', 'One more project, with its own event and replay allowance.', 0),
  ('ai_replay', 'module', 'AI replay summaries', 'Automatic AI summaries and issue detection on session replays.', 10),
  ('extended_replay', 'module', 'Extended replay retention', 'Keep session replays longer than the standard retention.', 20),
  ('s3_export', 'module', 'S3 export', 'Export your events and replays to your own S3 bucket.', 30),
  ('sso', 'module', 'Single sign-on', 'SAML and OIDC single sign-on for your organization.', 40),
  ('audit_log_advanced', 'module', 'Advanced audit log', 'Longer audit log retention, filters and export.', 50);

CREATE TABLE "billing_prices" (
  "stripe_price_id" TEXT NOT NULL,
  "product_key" TEXT NOT NULL,
  "currency" TEXT,
  "unit_amount" INTEGER,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "refreshed_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "billing_prices_pkey" PRIMARY KEY ("stripe_price_id"),
  CONSTRAINT "billing_prices_product_key_fkey" FOREIGN KEY ("product_key") REFERENCES "billing_products"("key") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "billing_prices_product_key_currency_idx" ON "billing_prices"("product_key", "currency");
