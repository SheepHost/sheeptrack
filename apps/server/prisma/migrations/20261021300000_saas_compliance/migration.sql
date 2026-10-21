-- SaaS & compliance: e-mail verification, org deletion grace, public key rotation, SSO domains, support access, partition drop.

ALTER TABLE "users" ADD COLUMN "email_verified_at" TIMESTAMPTZ;
UPDATE "users" SET "email_verified_at" = "created_at";

CREATE TABLE "email_verifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "used_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "email_verifications_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "email_verifications_token_hash_key" ON "email_verifications"("token_hash");
CREATE INDEX "email_verifications_user_id_idx" ON "email_verifications"("user_id");
ALTER TABLE "email_verifications" ADD CONSTRAINT "email_verifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "organizations" ADD COLUMN "deletion_requested_at" TIMESTAMPTZ, ADD COLUMN "deletion_scheduled_at" TIMESTAMPTZ;

ALTER TABLE "projects" ADD COLUMN "previous_public_key" TEXT, ADD COLUMN "previous_key_expires_at" TIMESTAMPTZ;
CREATE UNIQUE INDEX "projects_previous_public_key_key" ON "projects"("previous_public_key");

-- A domain can be claimed by several organizations until one proves ownership (DNS TXT); only verified claims are unique.
ALTER TABLE "org_domains" ADD COLUMN "verification_token" TEXT NOT NULL DEFAULT '';
DROP INDEX "org_domains_domain_key";
CREATE INDEX "org_domains_domain_idx" ON "org_domains"("domain");
CREATE UNIQUE INDEX "org_domains_verified_domain_key" ON "org_domains"("domain") WHERE "verified_at" IS NOT NULL;

-- FR-ORG-13: grant by an owner, read by the operator before a tenant is known (no RLS, like invitations).
CREATE TABLE "support_access_grants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "granted_by" UUID,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "revoked_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "support_access_grants_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "support_access_grants_organization_id_idx" ON "support_access_grants"("organization_id");
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SEC-06: drops monthly partitions whose whole range is older than `cutoff`. Partitions belong to the schema owner,
-- hence SECURITY DEFINER. The default partition is never dropped (its rows go through the per-project DELETE).
CREATE OR REPLACE FUNCTION drop_old_event_partitions(cutoff timestamptz)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
  n int := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('sheeptrack.ensure_event_partitions'));
  FOR r IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'events'::regclass AND c.relname ~ '^events_[0-9]{6}$'
  LOOP
    IF (make_timestamp(substr(r.relname, 8, 4)::int, substr(r.relname, 12, 2)::int, 1, 0, 0, 0) + interval '1 month') AT TIME ZONE 'UTC' <= cutoff THEN
      EXECUTE format('DROP TABLE %I', r.relname);
      n := n + 1;
    END IF;
  END LOOP;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION drop_old_event_partitions(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION drop_old_event_partitions(timestamptz) TO sheeptrack_app;
