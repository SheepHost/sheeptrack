-- Why a session has no (or an incomplete) replay, so the session page can say it instead of guessing.
-- replay_state: the latest `$replay` value an SDK reported on a page view or screen ('on', 'disabled', 'no_consent', ...);
--   replay_state_at: the time of the event that carried it, so a batch retried late cannot bring back an older value.
-- replay_refused: the last reason the server refused a chunk of the session ('quota', 'too_large', 'no_consent', 'disabled'),
--   or 'storage_missing' when the reconciliation found chunk rows whose blob was gone.
-- replay_purged_at: when the retention purge removed the session's replay.
-- Columns of an existing tenant table: its row-level security policy and the table grants already cover them.
ALTER TABLE "sessions" ADD COLUMN "replay_state" TEXT;
ALTER TABLE "sessions" ADD COLUMN "replay_state_at" TIMESTAMPTZ;
ALTER TABLE "sessions" ADD COLUMN "replay_refused" TEXT;
ALTER TABLE "sessions" ADD COLUMN "replay_purged_at" TIMESTAMPTZ;
