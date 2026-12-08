-- utm_medium, utm_term and utm_content next to source and campaign in the page view projection (web analytics "Top mediums / terms / contents").
-- New columns go last: st_pageview_fact returns the table's row type, and the triggers insert it as is.
ALTER TABLE "pageview_facts" ADD COLUMN "medium" TEXT, ADD COLUMN "term" TEXT, ADD COLUMN "content" TEXT;

CREATE OR REPLACE FUNCTION st_pageview_fact(e events) RETURNS pageview_facts LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT e.project_id, e.organization_id, e.ts, e.id, e.distinct_id, e.session_id, e.environment, e.props ->> 'app_version',
         st_url_path(COALESCE(e.props ->> 'url', e.props ->> 'screen', '')),
         COALESCE(NULLIF(e.props ->> 'utm_source', ''), st_url_host(e.props ->> 'referrer'), '(direct)'),
         NULLIF(e.props ->> 'utm_campaign', ''), NULLIF(e.props ->> 'country', ''), NULLIF(e.props ->> 'browser', ''),
         NULLIF(e.props ->> 'os', ''), NULLIF(e.props ->> 'platform', ''),
         NULLIF(e.props ->> 'utm_medium', ''), NULLIF(e.props ->> 'utm_term', ''), NULLIF(e.props ->> 'utm_content', '')
$$;

-- Existing page views get the new columns.
SELECT rebuild_pageview_facts();
