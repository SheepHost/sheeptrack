-- Optional password on a share link (#203). Links created before have none and keep working as they did.
-- `password_hash`: argon2id, like account passwords. `unlock_attempts` / `unlock_window_at`: tries in the current 15-minute window,
-- counted in the database before the password is checked, so that several instances or parallel requests share one budget per link.
ALTER TABLE "share_links" ADD COLUMN "password_hash" TEXT;
ALTER TABLE "share_links" ADD COLUMN "unlock_attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "share_links" ADD COLUMN "unlock_window_at" TIMESTAMPTZ;
