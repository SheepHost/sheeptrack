-- Single-use TOTP backup codes: SHA-256 hashes, one array element per unused code (a used code is removed).
ALTER TABLE "users" ADD COLUMN "totp_backup_hashes" TEXT[] NOT NULL DEFAULT '{}';
