-- S3 reconciliation merges the bucket listing (UTF-8 byte order) with replay_chunks in the same order, a page at a time:
-- it needs the keys of a project in byte order. Not modelled in schema.prisma (collation on an index column).
CREATE INDEX IF NOT EXISTS "replay_chunks_project_id_s3_key_idx" ON "replay_chunks" ("project_id", "s3_key" COLLATE "C");
