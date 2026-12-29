-- A code that nobody used and a session that happened were both left as ENDED. From now on the first
-- is CANCELLED, so that the history and its figures only count what happened. This tells apart the
-- ones from before. The version already running reads both in the same way.
UPDATE "Session" SET "status" = 'CANCELLED' WHERE "status" = 'ENDED' AND "startedAt" IS NULL;
