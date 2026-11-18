-- A checkpoint chunk can start a replay on its own (DOM: holds an rrweb full snapshot; frames: holds a frame).
-- The player seeks from the last checkpoint before the target instead of replaying the whole session from chunk 0.
ALTER TABLE "replay_chunks" ADD COLUMN "has_full_snapshot" BOOLEAN NOT NULL DEFAULT false;
-- The first chunk of a session always starts with a full snapshot.
UPDATE "replay_chunks" SET "has_full_snapshot" = true WHERE "seq" = 0;
