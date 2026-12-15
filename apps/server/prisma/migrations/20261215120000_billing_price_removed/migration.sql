-- A registered price the operator removed from sale. The row stays so that subscriptions already billed at that price
-- keep their plan: only the catalog, new orders and the revenue estimate leave it out. Re-registering the price clears it.
ALTER TABLE "billing_prices" ADD COLUMN "removed_at" TIMESTAMPTZ;
