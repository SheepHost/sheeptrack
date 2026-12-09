-- Extended replay retention (paid module extended_replay): a per-project duration beyond the base maximum of 90 days.
-- Null = not set. The retention job honours it only while the organization has the module; the 91..730 bounds are also enforced by the route.
ALTER TABLE "projects" ADD COLUMN "retention_replay_extended_days" INTEGER,
  ADD CONSTRAINT "projects_retention_replay_extended_days_check" CHECK ("retention_replay_extended_days" IS NULL OR "retention_replay_extended_days" BETWEEN 91 AND 730);
