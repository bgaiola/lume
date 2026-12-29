CREATE INDEX CONCURRENTLY "Session_organizationId_externalRef_createdAt_id_idx" ON "Session"("organizationId", "externalRef", "createdAt" DESC, "id" DESC);
