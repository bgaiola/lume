import { randomUUID } from 'node:crypto';

import { type AuthenticatedUser, type HandOverPeopleResponse } from '@lume/protocol';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../../common/prisma/prisma.service';
import { SignalingService } from '../../common/signaling/signaling.service';
import { holdTeam } from '../organizations/team-lock';
import { nameOf } from '../users/person';

import { SessionAccessService } from './session-access.service';
import { stillOpen } from './session-ending.service';
import { type SessionKey } from './session-key';
import { type Handover, type SessionRow } from './session.presenter';
import { SessionsService } from './sessions.service';

/**
 * Somebody else of the company goes on with an open session. The customer
 * stays in it. What they had allowed was for whoever attended them before.
 */
@Injectable()
export class SessionHandoverService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: SessionAccessService,
    private readonly sessions: SessionsService,
    private readonly signaling: SignalingService,
  ) {}

  /** Who can go on with it. */
  async people(user: AuthenticatedUser, key: SessionKey): Promise<HandOverPeopleResponse> {
    const session = await this.access.toManage(by(user), key);
    const { organizationId, hostUserId } = session;
    if (!organizationId || isForAnOutsider(session)) {
      return { people: [] };
    }
    const team = await this.prisma.user.findMany({
      where: { organizationId, id: { not: hostUserId } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return {
      people: team.map((person) => ({
        id: person.id,
        name: nameOf(person),
        email: person.email,
      })),
    };
  }

  async handOver(user: AuthenticatedUser, key: SessionKey, to: string): Promise<void> {
    if ((await this.access.toRead(by(user), key)).hostUserId === to) {
      // It is theirs already. Whoever repeats a request did not hear the answer.
      return;
    }
    const session = await this.access.toManage(by(user), key);
    this.sessions.assertOpen(session);
    if (isForAnOutsider(session)) {
      throw new ConflictException(
        'Esta sesión la abrió otro programa para alguien que no es de la empresa, y solo puede seguirla esa persona.',
      );
    }
    const { hostUserId: from, turn } = session;
    const at = new Date();
    const detail: Handover = { from, to, ...(user.id === from ? {} : { by: user.id }) };
    await this.prisma.$transaction(async (tx) => {
      // Whoever receives it is in the company until it is theirs. If they are
      // leaving, what they have open is ended afterwards, and this with it.
      const { organizationId } = session;
      const next =
        organizationId &&
        (await holdTeam(tx, organizationId)) &&
        (await tx.user.findUnique({ where: { id: to, organizationId } }));
      if (!next) {
        throw new NotFoundException('Member not found');
      }
      const { count } = await tx.session.updateMany({
        where: { id: session.id, turn, ...stillOpen, expiresAt: { gt: at } },
        data: { hostUserId: to, turn: turn + 1 },
      });
      if (!count) {
        throw new ConflictException('Esta sesión acaba de cambiar. Mira quién la atiende ahora.');
      }
      await tx.sessionEvent.create({
        data: {
          sessionId: session.id,
          id: randomUUID(),
          at,
          actor: 'TECHNICIAN',
          kind: 'HANDED_OVER',
          detail,
        },
      });
    });
    await this.signaling.handOver(session.id, { to, turn: turn + 1 });
  }
}

/**
 * A program named them, and they are not in the company. It would lose who
 * attended the session: their name is only there while they have it.
 */
const isForAnOutsider = ({ hostName }: SessionRow): boolean => hostName !== null;

const by = (user: AuthenticatedUser) => ({ kind: 'person', user, signInId: '' }) as const;
