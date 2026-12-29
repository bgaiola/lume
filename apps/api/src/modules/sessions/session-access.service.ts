import { type AuthenticatedUser } from '@lume/protocol';
import { ForbiddenException, Injectable } from '@nestjs/common';

import { PrismaService } from '../../common/prisma/prisma.service';

import { sessionNotFound, type SessionKey } from './session-key';
import { withHost, type SessionRow } from './session.presenter';

/** A part of the history: that of a company, or that of a person inside it or without one. */
export interface SessionScope {
  organizationId: string | null;
  hostUserId?: string;
}

/**
 * What somebody may see: the sessions of their company, and the ones they gave
 * before having any. What they did for a company they have left stays with it.
 */
export function visibleTo({
  id,
  organizationId,
}: Pick<AuthenticatedUser, 'id' | 'organizationId'>): SessionScope[] {
  const own = { organizationId: null, hostUserId: id };
  return organizationId ? [{ organizationId }, own] : [own];
}

/** Who may see a session, change it, and be in it. Every route by session starts here. */
@Injectable()
export class SessionAccessService {
  constructor(private readonly prisma: PrismaService) {}

  /** The whole team shares the history. */
  async toRead(user: AuthenticatedUser, key: SessionKey): Promise<SessionRow> {
    const session = await this.prisma.session.findFirst({
      where: { ...key, OR: visibleTo(user) },
      include: withHost,
    });
    if (!session) {
      throw sessionNotFound();
    }
    return session;
  }

  /** To write in it or end it: whoever gives it, or whoever runs the company. */
  async toManage(user: AuthenticatedUser, key: SessionKey): Promise<SessionRow> {
    const session = await this.toRead(user, key);
    if (session.hostUserId !== user.id && user.role !== 'OWNER' && user.role !== 'ADMIN') {
      throw new ForbiddenException('Esta sesión la atiende otra persona.');
    }
    return session;
  }

  /** To be in it and speak for the technician: only whoever gives it. */
  async toHost(user: AuthenticatedUser, key: SessionKey): Promise<SessionRow> {
    const session = await this.toRead(user, key);
    if (session.hostUserId !== user.id) {
      throw new ForbiddenException('Esta sesión la atiende otra persona.');
    }
    return session;
  }
}
