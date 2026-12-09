-- Daily usage rollup (incremental metering) and the per-organization watermark of the last rolled-up day.
CREATE TABLE org_usage_daily (
  organization_id uuid   NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  day             date   NOT NULL,
  metric          text   NOT NULL,
  value           bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (organization_id, day, metric)
);

CREATE TABLE org_metering_state (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  rolled_through  date NOT NULL
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['org_usage_daily', 'org_metering_state'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid) '
      'WITH CHECK (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;
