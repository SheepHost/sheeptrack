-- Retention of persons and identity links reads them by age within a project.
CREATE INDEX "persons_project_id_last_seen_idx" ON "persons"("project_id", "last_seen");
CREATE INDEX "identity_links_project_id_linked_at_idx" ON "identity_links"("project_id", "linked_at");
