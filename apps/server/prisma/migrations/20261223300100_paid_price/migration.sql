-- Stripe price of the plan line, and the one of the rights kept after a decrease. An upgrade in the same period credits what was
-- really paid (a subscriber may be on an older, lower price than the one on sale). Null = unknown: no credit above the current line.
ALTER TABLE "organizations"
  ADD COLUMN "billing_price_id" TEXT,
  ADD COLUMN "retained_price_id" TEXT;
