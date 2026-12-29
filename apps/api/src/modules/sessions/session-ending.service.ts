import { randomUUID } from 'node:crypto';

import { type SessionEndedEvent } from '@lume/protocol';
import { Injectable, Logger } from '@nestjs/common';
import { type Prisma, type SessionActor } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { SignalingService } from '../../common/signaling/signaling.service';

interface Cause {
  actor: SessionActor;
  /** What signaling is told, or null when it is the one who said it. */
  tell: SessionEndedEvent['reason'] | null;
}
const causes = {
  /** The technician, or whoever runs the company, pressed the button. */
  technician: { actor: 'TECHNICIAN', tell: 'technician' },
  /** The program that opened it closed it. */
  integration: { actor: 'SYSTEM', tell: 'technician' },
  /** Its technician has nothing to do in the company any more. */
  departure: { actor: 'SYSTEM', tell: 'technician' },
  /** Everybody had gone. */
  empty: { actor: 'SYSTEM', tell: null },
} as const satisfies Record<string, Cause>;
export type EndCause = keyof typeof causes;

const sweepSize = 200;

export const stillOpen = {
  status: { in: ['PENDING', 'ACTIVE'] },
} satisfies Prisma.SessionWhereInput;

/**
 * The end of a session. Several can come at the same time, from the
 * technician, the clock and an empty room. The first one is written down, with
 * its event, and the rest change nothing.
 */
@Injectable()
export class SessionEndingService {
  private readonly log = new Logger(SessionEndingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly signaling: SignalingService,
  ) {}

  async end(sessionId: string, cause: EndCause): Promise<void> {
    const { actor, tell } = causes[cause];
    const at = new Date();
    const ended = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.session.updateMany({
        where: { id: sessionId, ...stillOpen },
        data: { status: 'ENDED', endedAt: at },
      });
      if (count) {
        await tx.sessionEvent.create({
          data: {
            sessionId,
            id: randomUUID(),
            at,
            actor,
            kind: 'SESSION_ENDED',
            detail: { reason: cause },
          },
        });
      }
      return count > 0;
    });
    if (ended) {
      this.log.log({ sessionId, cause }, 'session ended');
    }
    if (tell) {
      // Also when it was over already: whoever insists may be seeing it still open.
      await this.signaling.end(sessionId, tell);
    }
  }

  /** Cuts whoever is still in sessions that are over in the history, or no longer in it. */
  cut(sessions: { id: string }[], reason: SessionEndedEvent['reason']): Promise<void> {
    return someAtATime(sessions, ({ id }) => this.signaling.end(id, reason));
  }

  /** Ends what somebody had open in a company they are leaving, or in all of them. */
  async endAllOf(hostUserId: string, organizationId?: string): Promise<void> {
    await this.leave(
      await this.prisma.session.findMany({
        where: { hostUserId, organizationId, ...stillOpen },
        select: { id: true },
      }),
    );
  }

  /** Ends sessions that whoever was giving them has to leave. */
  leave(sessions: { id: string }[]): Promise<void> {
    return someAtATime(sessions, ({ id }) => this.end(id, 'departure'));
  }

  /**
   * Ends the sessions that ran out of time, at the instant they did. Covers
   * what signaling cannot report: a restart, a lost message, a forgotten tab.
   * Answers how many.
   */
  async endExpired(): Promise<number> {
    let total = 0;
    let ended: { id: string }[];
    do {
      // One statement, so a session never ends without its event. Another
      // instance doing the same skips these rows and takes others.
      ended = await this.prisma.$queryRaw<{ id: string }[]>`
        WITH expired AS (
          SELECT "id" FROM "Session"
          WHERE "status" IN ('PENDING', 'ACTIVE') AND "expiresAt" <= now() AT TIME ZONE 'UTC'
          LIMIT ${sweepSize} FOR UPDATE SKIP LOCKED
        ), ended AS (
          UPDATE "Session" AS s
          SET "status" = 'ENDED', "endedAt" = s."expiresAt", "updatedAt" = now() AT TIME ZONE 'UTC'
          FROM expired WHERE s."id" = expired."id"
          RETURNING s."id", s."endedAt"
        )
        INSERT INTO "SessionEvent" ("sessionId", "id", "at", "actor", "kind", "detail")
        SELECT "id", gen_random_uuid(), "endedAt", 'SYSTEM', 'SESSION_ENDED', '{"reason":"expired"}'
        FROM ended
        RETURNING "sessionId" AS "id"`;
      total += ended.length;
      await this.cut(ended, 'expired');
    } while (ended.length === sweepSize);
    return total;
  }
}

/** Neither one by one nor all at once: each of them talks to the database, or to signaling. */
async function someAtATime<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
  const some = 10;
  for (let i = 0; i < items.length; i += some) {
    await Promise.all(items.slice(i, i + some).map(run));
  }
}
