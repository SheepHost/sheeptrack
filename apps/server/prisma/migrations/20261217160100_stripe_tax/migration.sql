-- Stripe Tax on Checkout: an operator switch, off by default (a seller under a VAT exemption collects no tax).
ALTER TABLE "billing_settings" ADD COLUMN "tax_enabled" BOOLEAN NOT NULL DEFAULT false;
