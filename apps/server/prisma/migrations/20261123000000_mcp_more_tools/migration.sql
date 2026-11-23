-- New MCP read tools (cohorts, dashboards, annotations) join the default allow-list of projects created from now on.
-- Existing projects keep the list their admin saw and saved: they tick the new tools in Settings > AI agents (MCP).
ALTER TABLE "projects" ALTER COLUMN "mcp_tools" SET DEFAULT ARRAY['get_project_overview', 'list_events', 'query_trends', 'query_funnel', 'query_retention', 'query_paths', 'list_errors', 'list_flags', 'get_experiment_results', 'install_check', 'list_cohorts', 'list_dashboards', 'list_annotations']::TEXT[];
