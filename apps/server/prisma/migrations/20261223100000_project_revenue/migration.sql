-- Which event is a purchase, which of its properties holds the amount, and the currency:
-- { "event", "amountProperty", "currency" (ISO 4217 code) or "currencyProperty" }. NULL = revenue is not set up.
ALTER TABLE "projects" ADD COLUMN "revenue" JSONB;
