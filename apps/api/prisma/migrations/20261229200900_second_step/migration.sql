-- Who also needs a code from their phone to sign in. A new table: the version already running
-- does not know about it, and nobody is in it until they turn it on.
CREATE TABLE "SecondStep" (
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "secret" TEXT NOT NULL,
    "recoveryCodes" TEXT[],
    "usedStep" INTEGER NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),

    CONSTRAINT "SecondStep_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "SecondStep" ADD CONSTRAINT "SecondStep_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
