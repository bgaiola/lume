-- The person who has been in each company the longest owns it. Everybody else is a technician.
UPDATE "User" AS person
SET "role" = CASE
    WHEN person."id" = (
        SELECT first."id" FROM "User" AS first
        WHERE first."organizationId" = person."organizationId"
        ORDER BY first."createdAt", first."id"
        LIMIT 1
    ) THEN 'OWNER'::"OrganizationRole"
    ELSE 'TECHNICIAN'::"OrganizationRole"
END
WHERE person."organizationId" IS NOT NULL AND person."role" IS NULL;
