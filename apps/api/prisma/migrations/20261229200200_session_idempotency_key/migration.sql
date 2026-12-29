-- Alone in its file: CONCURRENTLY does not run inside a transaction, and without it sessions
-- could not be created while the index is built. The same goes for the three that follow.
CREATE UNIQUE INDEX CONCURRENTLY "Session_idempotencyKey_key" ON "Session"("idempotencyKey");
