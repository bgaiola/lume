CREATE TABLE "EmailLoginCode" (
    "digest" CHAR(64) PRIMARY KEY,
    "email" TEXT NOT NULL,
    "codeHash" CHAR(64) NOT NULL,
    "attemptsLeft" INTEGER NOT NULL DEFAULT 5 CHECK ("attemptsLeft" BETWEEN 0 AND 5),
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "EmailLoginCode_email_issuedAt_idx" ON "EmailLoginCode" ("email", "issuedAt");
CREATE INDEX "EmailLoginCode_expiresAt_idx" ON "EmailLoginCode" ("expiresAt");
