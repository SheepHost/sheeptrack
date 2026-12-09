-- Cache of the "suspect commit" lookups (GitHub blame of a file and line at a release ref). One row per project, repo, ref, file and line.
-- found = false remembers that GitHub had no answer (file or ref missing) for a short while; expires_at bounds both kinds.
CREATE TABLE "github_blame_cache" (
    "project_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "repo" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "line" INTEGER NOT NULL,
    "found" BOOLEAN NOT NULL,
    "sha" TEXT,
    "author_login" TEXT,
    "message" TEXT,
    "committed_at" TIMESTAMPTZ,
    "url" TEXT,
    "expires_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "github_blame_cache_pkey" PRIMARY KEY ("project_id", "repo", "ref", "path", "line")
);

CREATE INDEX "github_blame_cache_expires_at_idx" ON "github_blame_cache"("expires_at");

-- Deleting the project (or its organization) takes its cache with it.
ALTER TABLE "github_blame_cache" ADD CONSTRAINT "github_blame_cache_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same tenant isolation as the other tenant tables (20261020000100_tenancy); app-role grants come from the default privileges.
ALTER TABLE "github_blame_cache" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "github_blame_cache" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
