import {
  type AuthenticatedUser,
  type Language,
  type Member,
  type OrganizationRole,
} from '@lume/protocol';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type Prisma, type User } from '@prisma/client';

import { EmailService } from '../../common/email/email.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { SecondStepService } from '../auth/second-step.service';
import { SignInsService } from '../auth/sign-ins.service';
import { SessionEndingService } from '../sessions/session-ending.service';
import { nameOf } from '../users/person';

import { TeamService } from './team.service';

/** The people of a company. */
@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly team: TeamService,
    private readonly signIns: SignInsService,
    private readonly secondStep: SecondStepService,
    private readonly email: EmailService,
    private readonly ending: SessionEndingService,
  ) {}

  async list(user: AuthenticatedUser): Promise<Member[]> {
    const members = await this.prisma.user.findMany({
      where: { organizationId: this.team.companyRunBy(user) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return this.present(members);
  }

  async setRole(
    user: AuthenticatedUser,
    memberId: string,
    role: OrganizationRole,
  ): Promise<Member> {
    const member = await this.team.change(user, async (tx, organizationId, actor) => {
      const target = await this.find(tx, organizationId, memberId);
      if (actor.role !== 'OWNER' && (target.role === 'OWNER' || role === 'OWNER')) {
        throw new ForbiddenException('Solo una persona titular puede decidir quién es titular.');
      }
      if (role !== 'OWNER') {
        await this.keepAnOwner(tx, target);
      }
      return tx.user.update({ where: { id: target.id }, data: { role } });
    });
    const [presented] = await this.present([member]);
    return presented as Member;
  }

  /**
   * Turns off the second step of somebody who cannot give a code any more. They
   * get to know, and whoever asks cannot do it to skip their own.
   */
  async resetSecondStep(
    user: AuthenticatedUser,
    memberId: string,
    language: Language,
  ): Promise<void> {
    if (memberId === user.id) {
      throw new ConflictException('La tuya se desactiva en Ajustes, con uno de tus códigos.');
    }
    const { member, actor, wasOn } = await this.team.change(user, async (tx, id, actor) => {
      const member = await this.find(tx, id, memberId);
      if (actor.role !== 'OWNER' && member.role === 'OWNER') {
        throw new ForbiddenException('Solo una persona titular puede hacerlo por otra.');
      }
      return { member, actor, wasOn: await this.secondStep.remove(tx, member.id) };
    });
    if (wasOn) {
      this.email.notify({ to: member.email, language, what: 'reset', who: nameOf(actor) });
    }
  }

  /**
   * Takes somebody out of the company, at once. What they did for it stays in
   * its history. Anybody may leave, and goes on signed in, on their own.
   */
  async remove(user: AuthenticatedUser, memberId: string): Promise<void> {
    const left =
      memberId === user.id
        ? await this.team.inside(user, (tx, _, self) => this.takeOut(tx, self))
        : await this.team.change(user, async (tx, organizationId, actor) => {
            const target = await this.find(tx, organizationId, memberId);
            if (actor.role !== 'OWNER' && target.role === 'OWNER') {
              throw new ForbiddenException('Solo una persona titular puede quitar a otra.');
            }
            await this.signIns.close({ userId: target.id }, tx);
            return this.takeOut(tx, target);
          });
    await this.ending.endAllOf(memberId, left);
  }

  /** Answers which company they were in. */
  private async takeOut(tx: Prisma.TransactionClient, member: User): Promise<string> {
    await this.keepAnOwner(tx, member);
    await tx.user.update({
      where: { id: member.id },
      data: { organizationId: null, role: null },
    });
    return this.team.companyOf(member);
  }

  private async find(
    tx: Prisma.TransactionClient,
    organizationId: string,
    id: string,
  ): Promise<User> {
    const member = await tx.user.findFirst({ where: { id, organizationId } });
    if (!member) {
      throw new NotFoundException('Member not found');
    }
    return member;
  }

  /** Only an owner touches an owner, so the last one is always who is asking. */
  private async keepAnOwner(
    tx: Prisma.TransactionClient,
    { id, role, organizationId }: User,
  ): Promise<void> {
    const others = { organizationId, id: { not: id } };
    if (role !== 'OWNER' || (await tx.user.count({ where: { ...others, role: 'OWNER' } }))) {
      return;
    }
    throw new ConflictException(
      (await tx.user.count({ where: others }))
        ? 'La empresa necesita al menos una persona titular. Antes de este cambio, haz titular a otra persona del equipo.'
        : 'Eres la única persona de la empresa, así que tienes que ser titular. Si ya no la necesitas, puedes deshacerla.',
    );
  }

  private async present(members: User[]): Promise<Member[]> {
    const ids = members.map(({ id }) => id);
    const [uses, withSecondStep] = await Promise.all([
      this.prisma.loginSession.groupBy({
        by: ['userId'],
        where: { userId: { in: ids } },
        _max: { lastUsedAt: true },
      }),
      this.secondStep.among(ids),
    ]);
    const lastSeen = new Map(uses.map(({ userId, _max }) => [userId, _max.lastUsedAt]));
    return members.map(({ id, email, name, role, createdAt }) => ({
      id,
      email,
      name,
      // The database gives a role to everybody in a company.
      role: role ?? 'TECHNICIAN',
      createdAt: createdAt.toISOString(),
      lastSeenAt: lastSeen.get(id)?.toISOString() ?? null,
      secondStep: withSecondStep.has(id),
    }));
  }
}
