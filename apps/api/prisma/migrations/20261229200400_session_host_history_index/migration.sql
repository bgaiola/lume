CREATE INDEX CONCURRENTLY "Session_hostUserId_createdAt_id_idx" ON "Session"("hostUserId", "createdAt" DESC, "id" DESC);
