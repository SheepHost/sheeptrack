-- get_dashboard_results, list_heatmap_pages and get_heatmap are on by default. The column default gains them for new projects.
ALTER TABLE "projects" ALTER COLUMN "mcp_tools" SET DEFAULT ARRAY['get_project_overview', 'list_events', 'query_trends', 'query_funnel', 'query_retention', 'query_paths', 'list_errors', 'list_flags', 'get_experiment_results', 'install_check', 'list_cohorts', 'list_dashboards', 'list_annotations', 'get_dashboard_results', 'list_heatmap_pages', 'get_heatmap']::TEXT[];

-- Projects whose list is still exactly one of the earlier defaults (10 tools, or 13 with the cohort, dashboard and note tools), in any order,
-- get the missing tools. A list an admin customised is left as it is. The server stays off until an admin turns it on.
UPDATE "projects"
SET "mcp_tools" = "mcp_tools" || ARRAY(SELECT t FROM unnest(ARRAY['get_project_overview', 'list_events', 'query_trends', 'query_funnel', 'query_retention', 'query_paths', 'list_errors', 'list_flags', 'get_experiment_results', 'install_check', 'list_cohorts', 'list_dashboards', 'list_annotations', 'get_dashboard_results', 'list_heatmap_pages', 'get_heatmap']::TEXT[]) AS t WHERE NOT t = ANY("mcp_tools"))
WHERE ("mcp_tools" IS NOT NULL AND cardinality("mcp_tools") = 10 AND "mcp_tools" @> ARRAY['get_project_overview', 'list_events', 'query_trends', 'query_funnel', 'query_retention', 'query_paths', 'list_errors', 'list_flags', 'get_experiment_results', 'install_check']::TEXT[])
   OR ("mcp_tools" IS NOT NULL AND cardinality("mcp_tools") = 13 AND "mcp_tools" @> ARRAY['get_project_overview', 'list_events', 'query_trends', 'query_funnel', 'query_retention', 'query_paths', 'list_errors', 'list_flags', 'get_experiment_results', 'install_check', 'list_cohorts', 'list_dashboards', 'list_annotations']::TEXT[]);
