-- `ai_replay` module back on the Anthropic API (instance key). Additive only: the organizations.ai_api_key* columns stay, unused.

-- Language the summary was written in (fr | en): a viewer reading in the other language is offered a regeneration.
ALTER TABLE "replay_ai_summaries" ADD COLUMN "lang" TEXT;

-- Operator settings (single row). Not tenant data, like billing_settings: no organization_id, no row-level security.
-- App-role grants come from the default privileges.
CREATE TABLE "ai_replay_settings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "summaries_per_month" INTEGER NOT NULL DEFAULT 500,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ai_replay_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_replay_settings_single_row" CHECK ("id" = 'default'),
    CONSTRAINT "ai_replay_settings_cap_range" CHECK ("summaries_per_month" BETWEEN 0 AND 1000000)
);
INSERT INTO "ai_replay_settings" ("id") VALUES ('default') ON CONFLICT DO NOTHING;

-- The summaries generated in a month are counted in org_usage under the metric 'ai_summaries' (period YYYY-MM, UTC), next to the
-- other monthly counters: same table, same row-level security, nothing to create.
