-- AI summaries of sessions (built from events, never from the recording). One row per session, replaced on regeneration.
CREATE TABLE "replay_ai_summaries" (
    "project_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "session_id" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "frictions" JSONB NOT NULL DEFAULT '[]',
    "repro_steps" JSONB NOT NULL DEFAULT '[]',
    "segments" JSONB NOT NULL DEFAULT '[]',
    "model" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "replay_ai_summaries_pkey" PRIMARY KEY ("project_id","session_id")
);

-- Deleting a session (API, GDPR erasure, retention) takes its summary with it.
ALTER TABLE "replay_ai_summaries" ADD CONSTRAINT "replay_ai_summaries_project_id_session_id_fkey"
  FOREIGN KEY ("project_id", "session_id") REFERENCES "sessions"("project_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same tenant isolation as the other tenant tables (20261020000100_tenancy).
ALTER TABLE "replay_ai_summaries" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "replay_ai_summaries" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
