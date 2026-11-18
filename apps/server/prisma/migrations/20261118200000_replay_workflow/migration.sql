-- Replay workflow: frustration score maintained at ingestion, playlists (saved filters / manual collections),
-- timestamped comments and per-user "seen" state. Every new table is tenant data: RLS like the other ones.

-- Frustration signals per session. Counters are bumped by the ingestion upsert; the score uses the same weights as
-- FRUSTRATION_WEIGHTS (src/replay/replay-workflow.lib.ts): rage 3, dead 1, error click 4, error 2.
-- IF NOT EXISTS here and on the index below: on a large base the operator adds them beforehand (docs/ops.md).
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "rage_clicks" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "dead_clicks" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "error_clicks" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "frustration_score" INTEGER NOT NULL DEFAULT 0;

-- Backfill from the events already stored (runs as owner: RLS does not apply).
UPDATE "sessions" s SET rage_clicks = f.rage, dead_clicks = f.dead, error_clicks = f.ec
FROM (
  SELECT project_id, session_id,
         count(*) FILTER (WHERE name = '$rageclick')::int AS rage,
         count(*) FILTER (WHERE name = '$deadclick')::int AS dead,
         count(*) FILTER (WHERE name = '$errorclick')::int AS ec
  FROM "events" WHERE session_id IS NOT NULL AND name IN ('$rageclick', '$deadclick', '$errorclick')
  GROUP BY project_id, session_id
) f
WHERE s.project_id = f.project_id AND s.id = f.session_id;
UPDATE "sessions" SET frustration_score = LEAST(3::bigint * rage_clicks + dead_clicks + 4::bigint * error_clicks + 2::bigint * error_count, 2147483647)::int
WHERE rage_clicks > 0 OR dead_clicks > 0 OR error_clicks > 0 OR error_count > 0;

-- Not CONCURRENTLY: prisma migrate deploy runs this file as one transaction, where it is refused.
CREATE INDEX IF NOT EXISTS "sessions_project_id_frustration_score_id_idx" ON "sessions"("project_id", "frustration_score" DESC, "id" DESC);

-- Playlists
CREATE TABLE "session_playlists" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "project_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "session_playlists_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "session_playlists_kind_check" CHECK ("kind" IN ('filters', 'collection'))
);
CREATE INDEX "session_playlists_project_id_created_at_idx" ON "session_playlists"("project_id", "created_at" DESC);
ALTER TABLE "session_playlists" ADD CONSTRAINT "session_playlists_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "session_playlist_items" (
    "playlist_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "session_id" TEXT NOT NULL,
    "added_by" UUID,
    "added_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "session_playlist_items_pkey" PRIMARY KEY ("playlist_id", "session_id")
);
CREATE INDEX "session_playlist_items_project_id_session_id_idx" ON "session_playlist_items"("project_id", "session_id");
ALTER TABLE "session_playlist_items" ADD CONSTRAINT "session_playlist_items_playlist_id_fkey" FOREIGN KEY ("playlist_id") REFERENCES "session_playlists"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "session_playlist_items" ADD CONSTRAINT "session_playlist_items_project_id_session_id_fkey" FOREIGN KEY ("project_id", "session_id") REFERENCES "sessions"("project_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Comments
CREATE TABLE "session_comments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "project_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "session_id" TEXT NOT NULL,
    "author_id" UUID,
    "offset_ms" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "session_comments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "session_comments_project_id_session_id_offset_ms_idx" ON "session_comments"("project_id", "session_id", "offset_ms");
ALTER TABLE "session_comments" ADD CONSTRAINT "session_comments_project_id_session_id_fkey" FOREIGN KEY ("project_id", "session_id") REFERENCES "sessions"("project_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "session_comments" ADD CONSTRAINT "session_comments_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Seen state
CREATE TABLE "session_views" (
    "project_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "session_id" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "viewed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "session_views_pkey" PRIMARY KEY ("project_id", "user_id", "session_id")
);
CREATE INDEX "session_views_project_id_session_id_idx" ON "session_views"("project_id", "session_id");
ALTER TABLE "session_views" ADD CONSTRAINT "session_views_project_id_session_id_fkey" FOREIGN KEY ("project_id", "session_id") REFERENCES "sessions"("project_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "session_views" ADD CONSTRAINT "session_views_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS: same tenant_isolation policy as the tables of 20261020000100_tenancy (grants come from the default privileges).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['session_playlists', 'session_playlist_items', 'session_comments', 'session_views'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid) '
      'WITH CHECK (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;
