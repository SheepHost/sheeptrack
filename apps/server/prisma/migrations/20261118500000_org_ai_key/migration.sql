-- Per-organization Anthropic API key for the replay AI summaries (encrypted with ENCRYPTION_KEY, falls back to the instance key).
ALTER TABLE "organizations" ADD COLUMN "ai_api_key" TEXT, ADD COLUMN "ai_api_key_hint" TEXT, ADD COLUMN "ai_api_key_set_at" TIMESTAMPTZ;
