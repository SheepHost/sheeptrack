-- `custom_roles` module: a custom role is a built-in base role (viewer, member, admin) minus some capabilities. It is assigned to a
-- member on the whole organization (memberships.custom_role_id) or on one project (project_members.custom_role_id).
CREATE TABLE "custom_roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "base_role" "Role" NOT NULL,
    "removed" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "custom_roles_pkey" PRIMARY KEY ("id"),
    -- Owners always keep full access: a custom role is never based on owner.
    CONSTRAINT "custom_roles_base_role_check" CHECK ("base_role" <> 'owner')
);

CREATE INDEX "custom_roles_organization_id_idx" ON "custom_roles"("organization_id");
-- Target of the composite foreign keys below: a membership can only point to a role of its own organization.
CREATE UNIQUE INDEX "custom_roles_id_organization_id_key" ON "custom_roles"("id", "organization_id");
-- Two roles of one organization cannot share a name, whatever the case.
CREATE UNIQUE INDEX "custom_roles_organization_id_name_key" ON "custom_roles"("organization_id", lower("name"));

ALTER TABLE "custom_roles" ADD CONSTRAINT "custom_roles_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "memberships" ADD COLUMN "custom_role_id" UUID;
ALTER TABLE "project_members" ADD COLUMN "custom_role_id" UUID;

-- NO ACTION (checked at the end of the statement), not RESTRICT: deleting an organization cascades to both the roles and the
-- memberships in one statement. Deleting a role still in use fails, so the service has to move its members first.
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_custom_role_id_fkey" FOREIGN KEY ("custom_role_id", "organization_id") REFERENCES "custom_roles"("id", "organization_id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_custom_role_id_fkey" FOREIGN KEY ("custom_role_id", "organization_id") REFERENCES "custom_roles"("id", "organization_id") ON DELETE NO ACTION ON UPDATE NO ACTION;
CREATE INDEX "memberships_custom_role_id_idx" ON "memberships"("custom_role_id") WHERE "custom_role_id" IS NOT NULL;
CREATE INDEX "project_members_custom_role_id_idx" ON "project_members"("custom_role_id") WHERE "custom_role_id" IS NOT NULL;

-- An owner is never restricted.
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_owner_no_custom_role_check" CHECK ("role" <> 'owner' OR "custom_role_id" IS NULL);

-- Same tenant isolation as the other tenant tables (20261020000100_tenancy); app-role grants come from the default privileges.
ALTER TABLE "custom_roles" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "custom_roles" USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
