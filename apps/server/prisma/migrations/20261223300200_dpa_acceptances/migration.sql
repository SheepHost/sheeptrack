-- Data processing agreement of the hosted offer: the operator's settings, and the proof of each acceptance.

CREATE TABLE "legal_settings" (
  "id"          TEXT PRIMARY KEY DEFAULT 'default' CHECK ("id" = 'default'),
  "dpa_enabled" BOOLEAN NOT NULL DEFAULT false,
  -- Shown to the owners who have not accepted yet. Nothing is blocked after it. Empty = no date announced.
  "dpa_deadline" DATE,
  "updated_at"  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO "legal_settings" ("id") VALUES ('default');

-- Proof of acceptance. No foreign key on purpose: the row outlives the organization and the account, so the names are copied as text.
-- It is removed 5 years after the deletion of the organization (purge_dpa_acceptances, daily retention task).
CREATE TABLE "dpa_acceptances" (
  "id"                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id"         UUID NOT NULL,
  "organization_name"       TEXT NOT NULL,
  "user_id"                 UUID NOT NULL,
  "user_email"              TEXT NOT NULL,
  "user_name"               TEXT,
  "user_role"               TEXT NOT NULL,
  "version"                 TEXT NOT NULL,
  "document_date"           TEXT NOT NULL,
  "language"                TEXT NOT NULL CHECK ("language" IN ('fr', 'en')),
  "text"                    TEXT NOT NULL,
  "text_sha256"             TEXT NOT NULL CHECK ("text_sha256" ~ '^[0-9a-f]{64}$'),
  "legal_name"              TEXT NOT NULL,
  "address"                 TEXT NOT NULL,
  "registration_number"     TEXT,
  "country"                 TEXT NOT NULL CHECK ("country" ~ '^[A-Z]{2}$'),
  "signatory_name"          TEXT NOT NULL,
  "signatory_title"         TEXT NOT NULL,
  "accepted_at"             TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  "organization_deleted_at" TIMESTAMPTZ
);
CREATE INDEX "dpa_acceptances_organization_id_accepted_at_idx" ON "dpa_acceptances" ("organization_id", "accepted_at" DESC);
CREATE INDEX "dpa_acceptances_organization_deleted_at_idx" ON "dpa_acceptances" ("organization_deleted_at") WHERE "organization_deleted_at" IS NOT NULL;

ALTER TABLE "dpa_acceptances" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "dpa_acceptances"
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
-- A proof is written once: the application can neither change nor delete it.
REVOKE UPDATE, DELETE, TRUNCATE ON "dpa_acceptances" FROM sheeptrack_app;

-- Starts the 5 years, whoever deletes the organization and however. Runs as the owner: the app role cannot update the table.
CREATE FUNCTION mark_dpa_acceptances_org_deleted() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE dpa_acceptances SET organization_deleted_at = now() WHERE organization_id = OLD.id AND organization_deleted_at IS NULL;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION mark_dpa_acceptances_org_deleted() FROM PUBLIC;
CREATE TRIGGER dpa_acceptances_org_deleted AFTER DELETE ON "organizations"
  FOR EACH ROW EXECUTE FUNCTION mark_dpa_acceptances_org_deleted();

-- The delay is fixed here and not a parameter: the application cannot ask for a proof to go sooner.
CREATE FUNCTION purge_dpa_acceptances() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n integer;
BEGIN
  DELETE FROM dpa_acceptances WHERE organization_deleted_at < now() - interval '5 years';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION purge_dpa_acceptances() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_dpa_acceptances() TO sheeptrack_app;
