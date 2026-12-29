CREATE INDEX CONCURRENTLY "Session_organizationId_createdAt_id_idx" ON "Session"("organizationId", "createdAt" DESC, "id" DESC);
