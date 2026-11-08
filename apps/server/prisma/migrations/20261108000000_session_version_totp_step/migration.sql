-- Revocable sessions (JWT claim `sv` must match) and TOTP replay protection (last accepted step).
ALTER TABLE "users"
  ADD COLUMN "session_version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "totp_last_step" INTEGER;
