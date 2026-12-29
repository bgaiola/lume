import { randomUUID } from 'node:crypto';

import { type ReportedSessionEvent } from '@lume/protocol';
import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { type Prisma, type SessionActor, type SessionEventKind } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';

import { sessionNotFound } from './session-key';

const mostEvents = 2_000;
const minute = 60_000;
/** Clocks are not all right, and a phone may be some seconds ahead. */
const aheadMs = minute;
const lateMs = 10 * minute;
const isPermission = /_(?:ALLOWED|DENIED)$/;

/** The record of a session: who did what, and what the customer allowed. */
@Injectable()
export class SessionEventsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Records what one side says it did, and answers how much of it was new.
   * Devices repeat what they are not sure has arrived. Nothing is dated after
   * `until`, for whoever was in it only until then.
   */
  async report(
    sessionId: string,
    actor: Extract<SessionActor, 'CUSTOMER' | 'TECHNICIAN'>,
    events: ReportedSessionEvent[],
    until?: Date,
  ): Promise<number> {
    if (actor === 'TECHNICIAN' && events.some(({ kind }) => isPermission.test(kind))) {
      throw new ForbiddenException('Only the customer can say what they allowed');
    }
    return this.prisma.$transaction(async (tx) => {
      // One report at a time for each session, so that the limit holds.
      await tx.$queryRaw`SELECT 1 FROM "Session" WHERE "id" = ${sessionId} FOR NO KEY UPDATE`;
      const session = await tx.session.findUnique({ where: { id: sessionId } });
      if (!session) {
        throw sessionNotFound();
      }
      const now = Date.now();
      const over = session.endedAt ?? session.expiresAt;
      if (now > over.getTime() + lateMs) {
        throw new ConflictException(
          'Esta sesión terminó hace demasiado tiempo y ya no se puede anotar nada en ella.',
        );
      }

      const ids = events.map(({ id }) => id.toLowerCase());
      const known = new Set(
        (
          await tx.sessionEvent.findMany({
            where: { sessionId, id: { in: ids } },
            select: { id: true },
          })
        ).map(({ id }) => id),
      );
      const room = Math.max(
        0,
        mostEvents - (await tx.sessionEvent.count({ where: { sessionId } })),
      );
      const latest = until?.getTime() ?? now + aheadMs;
      const fresh: Prisma.SessionEventCreateManyInput[] = [];
      for (const [index, { at, kind, detail }] of events.entries()) {
        const id = ids[index] as string;
        if (fresh.length < room && !known.has(id)) {
          known.add(id);
          fresh.push({
            sessionId,
            id,
            at: new Date(clamp(Date.parse(at), session.createdAt.getTime(), latest)),
            actor,
            kind,
            detail,
          });
        }
      }
      const { count } = await tx.sessionEvent.createMany({ data: fresh });
      return count;
    });
  }

  /** What the API itself saw happen, unless the session is already full. */
  async note(
    tx: Prisma.TransactionClient,
    sessionId: string,
    event: { actor: SessionActor; kind: SessionEventKind; at: Date },
  ): Promise<void> {
    if ((await tx.sessionEvent.count({ where: { sessionId } })) < mostEvents) {
      await tx.sessionEvent.create({ data: { ...event, sessionId, id: randomUUID() } });
    }
  }
}

const clamp = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), high);
