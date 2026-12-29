-- Teams, session history, sign-ins that can be revoked, invitations and keys for other programs.
--
-- Nothing here rewrites or scans an existing table: the new columns are empty or have a constant
-- default, which PostgreSQL keeps in its catalogue. The version already running ignores all of it.
-- The existing tables come last, so their brief locks are held for as little as possible.

CREATE TYPE "OrganizationRole" AS ENUM ('OWNER', 'ADMIN', 'TECHNICIAN');
CREATE TYPE "SessionOutcome" AS ENUM ('RESOLVED', 'PENDING', 'UNRESOLVED');
CREATE TYPE "SessionSource" AS ENUM ('PANEL', 'CONNECT');
CREATE TYPE "SessionActor" AS ENUM ('TECHNICIAN', 'CUSTOMER', 'SYSTEM');
CREATE TYPE "SessionEventKind" AS ENUM (
    'SESSION_CREATED', 'CUSTOMER_JOINED', 'CUSTOMER_LEFT', 'HANDED_OVER', 'SESSION_ENDED',
    'SHARE_STARTED', 'SHARE_STOPPED',
    'CONTROL_ALLOWED', 'CONTROL_DENIED', 'CONTROL_ENDED',
    'CAPTURE_ALLOWED', 'CAPTURE_DENIED',
    'RECORD_ALLOWED', 'RECORD_DENIED', 'RECORD_ENDED',
    'DISPLAY_ALLOWED', 'DISPLAY_DENIED',
    'CLIPBOARD_ALLOWED', 'CLIPBOARD_DENIED', 'CLIPBOARD_ENDED',
    'FILE_TO_CUSTOMER', 'FILE_TO_TECHNICIAN',
    'VOICE_STARTED', 'VOICE_ENDED',
    'RATED'
);

CREATE TABLE "SessionEvent" (
    "sessionId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "actor" "SessionActor" NOT NULL,
    "kind" "SessionEventKind" NOT NULL,
    "detail" JSONB,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionEvent_pkey" PRIMARY KEY ("sessionId", "id")
);

CREATE TABLE "LoginSession" (
    "id" TEXT NOT NULL,
    "digest" CHAR(64) NOT NULL,
    "userId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "LoginSession_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LoginSession_digest_key" ON "LoginSession"("digest");
CREATE INDEX "LoginSession_userId_lastUsedAt_idx" ON "LoginSession"("userId", "lastUsedAt");
CREATE INDEX "LoginSession_createdAt_idx" ON "LoginSession"("createdAt");

CREATE TABLE "Invitation" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "OrganizationRole" NOT NULL,
    "digest" CHAR(64) NOT NULL,
    "invitedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Invitation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Invitation_digest_key" ON "Invitation"("digest");
CREATE UNIQUE INDEX "Invitation_organizationId_email_key" ON "Invitation"("organizationId", "email");
CREATE INDEX "Invitation_email_idx" ON "Invitation"("email");

CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "digest" CHAR(64) NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ApiKey_digest_key" ON "ApiKey"("digest");
CREATE INDEX "ApiKey_organizationId_idx" ON "ApiKey"("organizationId");

-- The record of who allowed what is only worth something if nobody can edit it. Rows leave with
-- their session, and only in a transaction that says so: SET LOCAL lume.erase = 'on'.
CREATE FUNCTION "lume_session_event_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'UPDATE' AND current_setting('lume.erase', true) = 'on' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'SessionEvent is append-only: % refused', TG_OP
        USING ERRCODE = 'restrict_violation';
END
$$;
CREATE TRIGGER "SessionEvent_append_only"
    BEFORE UPDATE OR DELETE ON "SessionEvent"
    FOR EACH ROW EXECUTE FUNCTION "lume_session_event_append_only"();
CREATE TRIGGER "SessionEvent_no_truncate"
    BEFORE TRUNCATE ON "SessionEvent"
    FOR EACH STATEMENT EXECUTE FUNCTION "lume_session_event_append_only"();

ALTER TABLE "LoginSession" ADD CONSTRAINT "LoginSession_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_invitedById_fkey"
    FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SessionEvent" ADD CONSTRAINT "SessionEvent_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Session"
    ADD COLUMN "outcome" "SessionOutcome",
    ADD COLUMN "summary" TEXT,
    ADD COLUMN "notes" TEXT,
    ADD COLUMN "rating" SMALLINT,
    ADD COLUMN "ratingComment" TEXT,
    ADD COLUMN "ratedAt" TIMESTAMP(3),
    ADD COLUMN "externalRef" TEXT,
    ADD COLUMN "source" "SessionSource" NOT NULL DEFAULT 'PANEL',
    ADD COLUMN "turn" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "endUntold" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "idempotencyKey" CHAR(64);

ALTER TABLE "User"
    ADD COLUMN "role" "OrganizationRole",
    ADD COLUMN "joinedAt" TIMESTAMP(3);

-- A role, and the day somebody joined, exist exactly while there is a company. The version that is
-- still running, or one we go back to, only knows how to write the company, so the database
-- completes the rest: whoever opens a company owns it.
CREATE FUNCTION "lume_role_follows_company"() RETURNS trigger LANGUAGE plpgsql
SET search_path FROM CURRENT AS $$
BEGIN
    IF NEW."organizationId" IS NULL THEN
        NEW."role" := NULL;
        NEW."joinedAt" := NULL;
        RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' OR OLD."organizationId" IS DISTINCT FROM NEW."organizationId" THEN
        NEW."joinedAt" := now() AT TIME ZONE 'UTC';
    END IF;
    IF NEW."role" IS NULL THEN
        IF EXISTS (
            SELECT 1 FROM "User" AS other
            WHERE other."organizationId" = NEW."organizationId" AND other."id" <> NEW."id"
        ) THEN
            NEW."role" := 'TECHNICIAN';
        ELSE
            NEW."role" := 'OWNER';
        END IF;
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "User_role_follows_company"
    BEFORE INSERT OR UPDATE OF "organizationId", "role" ON "User"
    FOR EACH ROW EXECUTE FUNCTION "lume_role_follows_company"();
