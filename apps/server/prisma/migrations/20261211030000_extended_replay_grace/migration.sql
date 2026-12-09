-- Grace period for extended replay: when the organization is first seen without the extended_replay module, the retention job stores
-- the date here; replays inside the extended duration are kept for 30 more days, then purged. Cleared when the module is back.
ALTER TABLE "projects" ADD COLUMN "retention_replay_extended_lost_at" TIMESTAMPTZ;
