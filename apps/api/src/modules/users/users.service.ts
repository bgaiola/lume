import { type Readable } from 'node:stream';

import { type AuthenticatedUser, type UpdateMeRequest } from '@lume/protocol';
import { ConflictException, Injectable } from '@nestjs/common';
import { type Prisma, type User } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { SecondStepService } from '../auth/second-step.service';
import { SignInsService } from '../auth/sign-ins.service';
import { holdTeam } from '../organizations/team-lock';
import { visibleTo } from '../sessions/session-access.service';
import { SessionEndingService, stillOpen } from '../sessions/session-ending.service';
import { SessionHistoryService } from '../sessions/session-history.service';

import { addressOfNobody, newPersonId, nobody, toAuthenticatedUser } from './person';

/** Years of sessions go in one transaction: all of it, or nothing. */
const erasingLimitMs = 60_000;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signIns: SignInsService,
    private readonly secondStep: SecondStepService,
    private readonly history: SessionHistoryService,
    private readonly ending: SessionEndingService,
  ) {}

  async rename(id: string, { name }: UpdateMeRequest): Promise<AuthenticatedUser> {
    return toAuthenticatedUser(await this.prisma.user.update({ where: { id }, data: { name } }));
  }

  /** All we know about somebody. */
  async export(user: AuthenticatedUser, signInId: string): Promise<Readable> {
    const organization = user.organizationId
      ? await this.prisma.organization.findUnique({
          where: { id: user.organizationId },
          select: { name: true },
        })
      : null;
    const [devices, secondStep] = await Promise.all([
      this.signIns.devices(user.id, signInId),
      this.secondStep.state(user.id),
    ]);
    return this.history.export(
      { exportedAt: new Date().toISOString(), user, organization, devices, secondStep },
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
        const person = await this.take(tx, id);
        if (!person) {
          return null;
        }
        const { organizationId } = person;
        const lastOf = (await this.isLastOf(tx, person)) ? organizationId : null;

        const theirs: Prisma.SessionWhereInput = {
          OR: [
            { hostUserId: id, organizationId: null },
            ...(lastOf ? [{ organizationId: lastOf }] : []),
          ],
        };
        const open = await tx.session.findMany({
          where: { ...theirs, ...stillOpen },
          select: { id: true },
        });
        // The record of a session only goes where the database is told so.
        await tx.$executeRaw`SET LOCAL lume.erase = 'on'`;
        await tx.session.deleteMany({ where: theirs });
        if (lastOf) {
          await tx.organization.delete({ where: { id: lastOf } });
        }
        // What stays is given by nobody from now on. The person goes in any case, and
        // so there is nobody to finish whatever they were doing at this moment.
        const stays = (await tx.session.count({ where: { hostUserId: id } })) > 0;
        const heirId = stays ? newPersonId() : null;
        if (heirId) {
          await tx.user.create({
            data: { id: heirId, email: addressOfNobody(heirId), name: nobody.name, guest: true },
          });
          await tx.session.updateMany({
            where: { hostUserId: id },
            data: { hostUserId: heirId, hostName: null },
          });
        }
        await tx.user.deleteMany({ where: { id } });
        return { open, heirId };
      },
      { timeout: erasingLimitMs },
    );
    if (erased) {
      await this.ending.cut(erased.open, 'technician');
    }
    if (erased?.heirId) {
      await this.ending.endAllOf(erased.heirId);
    }
  }

  /**
   * Somebody as they are now, and with no way in. Until this is over the people
   * of their company do not change, and no program gives them a session. Others
   * take the company, the code and the person in this order too, or two of them
   * could be waiting for each other.
   */
  private async take(tx: Prisma.TransactionClient, id: string): Promise<User | null> {
    const before = await tx.user.findUnique({ where: { id } });
    if (!before) {
      return null;
    }
    if (before.organizationId) {
      await holdTeam(tx, before.organizationId);
    }
    await tx.emailLoginCode.deleteMany({ where: { email: before.email } });
    await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${id} FOR UPDATE`;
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
