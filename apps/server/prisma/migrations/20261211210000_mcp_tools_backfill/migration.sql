-- Projects created before the cohort, dashboard and annotation tools existed never got them in their allow-list (the earlier
-- migration only changed the column default). Add them to the lists that are still exactly the original default, in any order,
-- and leave every list an admin customised as it is.
UPDATE "projects"
SET "mcp_tools" = "mcp_tools" || ARRAY['list_cohorts', 'list_dashboards', 'list_annotations']::TEXT[]
WHERE cardinality("mcp_tools") = 10
  AND "mcp_tools" @> ARRAY['get_project_overview', 'list_events', 'query_trends', 'query_funnel', 'query_retention', 'query_paths', 'list_errors', 'list_flags', 'get_experiment_results', 'install_check']::TEXT[];
