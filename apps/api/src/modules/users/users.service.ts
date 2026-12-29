import { type Readable } from 'node:stream';

import { type AuthenticatedUser, type UpdateMeRequest } from '@lume/protocol';
import { ConflictException, Injectable } from '@nestjs/common';
import { type Prisma, type User } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { SignInsService } from '../auth/sign-ins.service';
import { holdTeam } from '../organizations/team-lock';
import { visibleTo } from '../sessions/session-access.service';
import { SessionEndingService } from '../sessions/session-ending.service';
import { SessionHistoryService } from '../sessions/session-history.service';

import { erasedAddress, nobody, toAuthenticatedUser } from './person';

/** Years of sessions go in one transaction: all of it, or nothing. */
const erasingLimitMs = 60_000;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signIns: SignInsService,
    private readonly history: SessionHistoryService,
    private readonly ending: SessionEndingService,
  ) {}

  async rename(id: string, { name }: UpdateMeRequest): Promise<AuthenticatedUser> {
    return toAuthenticatedUser(await this.prisma.user.update({ where: { id }, data: { name } }));
  }

  /** All we know about somebody. */
  async export(user: AuthenticatedUser, signInId: string | null): Promise<Readable> {
    const organization = user.organizationId
      ? await this.prisma.organization.findUnique({
          where: { id: user.organizationId },
          select: { name: true },
        })
      : null;
    const devices = await this.signIns.devices(user.id, signInId);
    return this.history.export(
      { exportedAt: new Date().toISOString(), user, organization, devices },
      visibleTo(user).map((scope) => ({ ...scope, hostUserId: user.id })),
    );
  }

  /**
   * Erases somebody and the sessions they gave on their own. What they did for
   * a company is its history, and it has to be able to show who allowed what:
   * it stays there, by nobody. A company goes with the last of its people.
   */
  async erase(id: string): Promise<void> {
    const erased = await this.prisma.$transaction(
      async (tx) => {
        const person = await this.withTeamHeld(tx, id);
        if (!person) {
          return null;
        }
        const { email, organizationId } = person;
        const lastOf = (await this.isLastOf(tx, person)) ? organizationId : null;

        const theirs: Prisma.SessionWhereInput = {
          OR: [
            { hostUserId: id, organizationId: null },
            ...(lastOf ? [{ organizationId: lastOf }] : []),
          ],
        };
        const open = await tx.session.findMany({
          where: { ...theirs, status: { in: ['PENDING', 'ACTIVE'] } },
          select: { id: true },
        });
        // The record of a session only goes where the database is told so.
        await tx.$executeRaw`SET LOCAL lume.erase = 'on'`;
        await tx.session.deleteMany({ where: theirs });
        if (lastOf) {
          await tx.organization.delete({ where: { id: lastOf } });
        }
        await tx.emailLoginCode.deleteMany({ where: { email } });

        if (await tx.session.count({ where: { hostUserId: id } })) {
          await tx.loginSession.deleteMany({ where: { userId: id } });
          await tx.user.update({
            where: { id },
            data: {
              email: erasedAddress(id),
              name: nobody.name,
              avatarUrl: null,
              organizationId: null,
            },
          });
        } else {
          await tx.user.deleteMany({ where: { id } });
        }
        return { open, left: lastOf ? null : organizationId };
      },
      { timeout: erasingLimitMs },
    );
    if (erased) {
      await this.ending.cut(erased.open, 'technician');
    }
    if (erased?.left) {
      await this.ending.endAllOf(id, erased.left);
    }
  }

  /** Somebody as they are now, with the people of their company unable to change meanwhile. */
  private async withTeamHeld(tx: Prisma.TransactionClient, id: string): Promise<User | null> {
    const before = await tx.user.findUnique({ where: { id }, select: { organizationId: true } });
    if (before?.organizationId) {
      await holdTeam(tx, before.organizationId);
    }
    return tx.user.findUnique({ where: { id } });
  }

  /** Whether nobody else is left in the company. Refuses to leave a team without an owner. */
  private async isLastOf(
    tx: Prisma.TransactionClient,
    { id, role, organizationId }: User,
  ): Promise<boolean> {
    if (!organizationId) {
      return false;
    }
    const others = { organizationId, id: { not: id } };
    if (!(await tx.user.count({ where: others }))) {
      return true;
    }
    if (role === 'OWNER' && !(await tx.user.count({ where: { ...others, role: 'OWNER' } }))) {
      throw new ConflictException(
        'Eres la única persona titular de tu empresa. Antes de eliminar tu cuenta, haz titular a otra persona del equipo.',
      );
    }
    return false;
  }
}
