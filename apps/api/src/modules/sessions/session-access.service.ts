import { type AuthenticatedUser } from '@lume/protocol';
import { ForbiddenException, Injectable } from '@nestjs/common';
import { type Prisma, type Session } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { type Attendant } from '../auth/auth.guard';

import { sessionNotFound, type SessionKey } from './session-key';
import { withHost, type SessionRow } from './session.presenter';

/** A part of the history: that of a company, or that of a person inside it or without one. */
export interface SessionScope {
  organizationId: string | null;
  hostUserId?: string;
}

/**
 * What somebody may see: the sessions of their company, and the ones they gave
 * before having any. What they did for another company, because they were in it
 * or because its program named them, stays with it.
 */
export function visibleTo({
  id,
  organizationId,
}: Pick<AuthenticatedUser, 'id' | 'organizationId'>): SessionScope[] {
  const own = { organizationId: null, hostUserId: id };
  return organizationId ? [{ organizationId }, own] : [own];
}

/** The same for whoever attends. A link reaches its session, whoever they are in Lume. */
export function reachOf(who: Attendant): Prisma.SessionWhereInput {
  return who.kind === 'link'
    ? { id: who.sessionId, hostUserId: who.hostUserId }
    : { OR: visibleTo(who.user) };
}

/** Who may see a session, change it, and be in it. Every route by session starts here. */
@Injectable()
export class SessionAccessService {
  constructor(private readonly prisma: PrismaService) {}

  /** The whole team shares the history. */
  async toRead(who: Attendant, key: SessionKey): Promise<SessionRow> {
    const session = await this.prisma.session.findFirst({
      where: { AND: [key, reachOf(who)] },
      include: withHost,
    });
    if (!session) {
      throw sessionNotFound();
    }
    return session;
  }

  /** To write in it or end it: whoever gives it, or whoever runs the company. */
  async toManage(who: Attendant, key: SessionKey): Promise<SessionRow> {
    const session = await this.toRead(who, key);
    const role = who.kind === 'person' ? who.user.role : null;
    if (!gives(who, session) && role !== 'OWNER' && role !== 'ADMIN') {
      throw new ForbiddenException('Esta sesión la atiende otra persona.');
    }
    return session;
  }

  /**
   * To say what the technician did in it: whoever gives it, or gave it until a
   * moment ago. What they were doing when they handed it over ends then.
   */
  async toReport(who: Attendant, key: SessionKey): Promise<{ id: string; until?: Date }> {
    const session = await this.toRead(who, key);
    const handedOver =
      who.kind === 'person' &&
      !gives(who, session) &&
      (await this.prisma.sessionEvent.findFirst({
        where: {
          sessionId: session.id,
          kind: 'HANDED_OVER',
          detail: { path: ['from'], equals: who.user.id },
          at: { gt: new Date(Date.now() - lateReportMs) },
        },
        orderBy: { seq: 'desc' },
      }));
    return handedOver ? { id: session.id, until: handedOver.at } : this.toHost(who, key);
  }

  /** To be in it and speak for the technician: only whoever gives it. */
  async toHost(who: Attendant, key: SessionKey): Promise<SessionRow> {
    const session = await this.toRead(who, key);
    if (!gives(who, session)) {
      throw new ForbiddenException('Esta sesión la atiende otra persona.');
    }
    return session;
  }
}

/** How long after handing a session over its last moments can still arrive. */
const lateReportMs = 10 * 60_000;

const gives = (who: Attendant, { hostUserId }: Session): boolean =>
  hostUserId === (who.kind === 'link' ? who.hostUserId : who.user.id);
