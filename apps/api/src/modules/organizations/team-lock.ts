import { type Prisma } from '@prisma/client';

/**
 * Keeps the people, invitations and keys of a company as they are until the
 * transaction ends. Whatever depends on how many there are, or on who has which
 * role, is decided one at a time: otherwise two owners could each leave
 * because the other one stays. People who open a session do not wait for it. A
 * program does, because it names somebody who may be coming or going. Answers
 * whether the company is still there.
 */
export async function holdTeam(
  tx: Prisma.TransactionClient,
  organizationId: string,
): Promise<boolean> {
  const found = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM "Organization" WHERE "id" = ${organizationId} FOR NO KEY UPDATE`;
  return found.length > 0;
}
