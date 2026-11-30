-- CreateTable
CREATE TABLE "UsedMagicLink" (
    "digest" CHAR(64) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UsedMagicLink_pkey" PRIMARY KEY ("digest")
);

-- CreateIndex
CREATE INDEX "UsedMagicLink_expiresAt_idx" ON "UsedMagicLink"("expiresAt");
