-- Past page views get the source of 20261223900000_visit_sources. Only one thing changed for them: a page opened from the same site has no
-- source any more. A migration of its own, so the lock ALTER TABLE takes on pageview_facts is already released, and an UPDATE of these rows
-- alone, not rebuild_pageview_facts(): it reads a long history without blocking the ingestion of the server version still running.
UPDATE "pageview_facts" f SET "source" = NULL
FROM "events" e
WHERE e.project_id = f.project_id AND e.ts = f.ts AND e.id = f.id AND e.name IN ('$pageview', '$screen')
  AND f.source IS NOT NULL AND st_visit_source(e.props) IS NULL;
