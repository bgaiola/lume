-- A program may name anybody to give a session, without putting them in its company: the session
-- keeps the name that the program gave them, and whoever was not here before is marked as a guest.
-- As before, neither column rewrites its table, and the version already running ignores both.
ALTER TABLE "Session" ADD COLUMN "hostName" TEXT;
ALTER TABLE "User" ADD COLUMN "guest" BOOLEAN NOT NULL DEFAULT false;
