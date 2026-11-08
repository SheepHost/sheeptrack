-- Hosted MCP server settings per project: disabled by default, read tools allowed once enabled, writes off.
ALTER TABLE "projects" ADD COLUMN "mcp_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "mcp_tools" TEXT[] DEFAULT ARRAY['get_project_overview', 'list_events', 'query_trends', 'query_funnel', 'query_retention', 'query_paths', 'list_errors', 'list_flags', 'get_experiment_results', 'install_check']::TEXT[],
ADD COLUMN "mcp_write" BOOLEAN NOT NULL DEFAULT false;
