-- Traffic sources: a page opened from another page of the same site is not an arrival. It used to count as "(direct)" or as the site's own
-- host name, which buried the real sources. Its source is now NULL, and the top sources only count the page views that start a visit.
ALTER TABLE "pageview_facts" ALTER COLUMN "source" DROP NOT NULL;

-- utm_source, else the referring site ("www." apart, it is the same site), else "(direct)"; NULL inside the site.
CREATE FUNCTION st_visit_source(props jsonb) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN NULLIF(props ->> 'utm_source', '') IS NOT NULL THEN props ->> 'utm_source'
    WHEN regexp_replace(st_url_host(props ->> 'referrer'), '^www\.', '') = regexp_replace(st_url_host(props ->> 'url'), '^www\.', '') THEN NULL
    ELSE COALESCE(st_url_host(props ->> 'referrer'), '(direct)')
  END
$$;
GRANT EXECUTE ON FUNCTION st_visit_source(jsonb) TO sheeptrack_app;

CREATE OR REPLACE FUNCTION st_pageview_fact(e events) RETURNS pageview_facts LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT e.project_id, e.organization_id, e.ts, e.id, e.distinct_id, e.session_id, e.environment, e.props ->> 'app_version',
         st_url_path(COALESCE(e.props ->> 'url', e.props ->> 'screen', '')),
         st_visit_source(e.props),
         NULLIF(e.props ->> 'utm_campaign', ''), NULLIF(e.props ->> 'country', ''), NULLIF(e.props ->> 'browser', ''),
         NULLIF(e.props ->> 'os', ''), NULLIF(e.props ->> 'platform', ''),
         NULLIF(e.props ->> 'utm_medium', ''), NULLIF(e.props ->> 'utm_term', ''), NULLIF(e.props ->> 'utm_content', '')
$$;

-- Past page views too.
SELECT rebuild_pageview_facts();
