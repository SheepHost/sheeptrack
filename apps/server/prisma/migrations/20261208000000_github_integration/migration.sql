-- Per-project GitHub integration. Non-secret settings live on projects (no RLS: the dashboard and the sync job read them);
-- the token, the webhook secret and the sync state live in github_links (RLS).
ALTER TABLE "projects" ADD COLUMN "github_auto_issues" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "github_auto_since" TIMESTAMPTZ,
ADD COLUMN "github_auto_threshold" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN "github_html_url" TEXT,
ADD COLUMN "github_repo" TEXT,
ADD COLUMN "github_repo_id" BIGINT,
ADD COLUMN "github_source_root" TEXT NOT NULL DEFAULT '',
ADD COLUMN "github_tag_prefix" TEXT NOT NULL DEFAULT '';

-- github_state: pending (claimed, being created) | open | closed | gone.
ALTER TABLE "issues" ADD COLUMN "github_claimed_at" TIMESTAMPTZ,
ADD COLUMN "github_issue_number" INTEGER,
ADD COLUMN "github_issue_url" TEXT,
ADD COLUMN "github_state" TEXT;

CREATE INDEX "issues_project_id_github_state_idx" ON "issues"("project_id", "github_state");
-- Webhook lookup by issue number; one SheepTrack issue per GitHub issue. Partial, so not in schema.prisma (like org_domains_verified_domain_key).
CREATE UNIQUE INDEX "issues_project_id_github_issue_number_key" ON "issues"("project_id", "github_issue_number") WHERE "github_issue_number" IS NOT NULL;

-- Imported annotations (GitHub releases) are deduplicated on their external id; manual ones have none (NULLs never conflict).
ALTER TABLE "annotations" ADD COLUMN "external_id" TEXT,
ADD COLUMN "source" TEXT;
CREATE UNIQUE INDEX "annotations_project_id_external_id_key" ON "annotations"("project_id", "external_id");

CREATE TABLE "github_links" (
    "project_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "token_enc" TEXT NOT NULL,
    "token_hint" TEXT NOT NULL,
    "webhook_secret_enc" TEXT NOT NULL,
    "repo_private" BOOLEAN NOT NULL DEFAULT true,
    "last_error" TEXT,
    "paused_until" TIMESTAMPTZ,
    "last_webhook_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "github_links_pkey" PRIMARY KEY ("project_id")
);

-- Deleting the project (or its organization) takes the link and its secrets with it.
ALTER TABLE "github_links" ADD CONSTRAINT "github_links_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same tenant isolation as the other tenant tables (20261020000100_tenancy); app-role grants come from the default privileges.
ALTER TABLE "github_links" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "github_links" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
