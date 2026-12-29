import { type AuthenticatedUser } from '@lume/protocol';
import { ForbiddenException, Injectable } from '@nestjs/common';
import { type Prisma, type User } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';

import { holdTeam } from './team-lock';

type Belonging = Pick<AuthenticatedUser, 'organizationId' | 'role'>;

type InTeam<T> = (tx: Prisma.TransactionClient, organizationId: string, actor: User) => Promise<T>;

/** Who may run a company, asked in one place. */
@Injectable()
export class TeamService {
  constructor(private readonly prisma: PrismaService) {}

  /** The company somebody belongs to. */
  companyOf({ organizationId }: Belonging): string {
    if (!organizationId) {
      throw noCompany();
    }
    return organizationId;
  }

  /** The company somebody runs: to look at its people, invitations and keys. */
  companyRunBy(user: Belonging): string {
    const organizationId = this.companyOf(user);
    if (user.role !== 'OWNER' && user.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Solo pueden hacerlo las personas titulares y las de administración de la empresa.',
      );
    }
    return organizationId;
  }

  /**
   * Does something in the company of somebody, alone, and with them as they are
   * when their turn comes: another change may just have taken their role away,
   * or them out of it.
   */
  inside<T>(user: AuthenticatedUser, run: InTeam<T>, limitMs?: number): Promise<T> {
    const organizationId = this.companyOf(user);
    return this.prisma.$transaction(
      async (tx) => {
        await holdTeam(tx, organizationId);
        const actor = await tx.user.findUnique({ where: { id: user.id, organizationId } });
        if (!actor) {
          throw noCompany();
        }
        return run(tx, organizationId, actor);
      },
      { timeout: limitMs },
    );
  }

  /** The same, for what only those who run the company may do. */
  change<T>(user: AuthenticatedUser, run: InTeam<T>): Promise<T> {
    this.companyRunBy(user);
    return this.inside(user, (tx, organizationId, actor) => {
      this.companyRunBy(actor);
      return run(tx, organizationId, actor);
    });
  }
}

const noCompany = (): Error => new ForbiddenException('Todavía no perteneces a ninguna empresa.');
