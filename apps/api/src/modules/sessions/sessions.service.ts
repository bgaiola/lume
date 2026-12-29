import { randomUUID } from 'node:crypto';

import {
  type AuthenticatedUser,
  type HostTokenResponse,
  type JoinSessionRequest,
  type JoinSessionResponse,
  type RateSessionRequest,
  type SessionInfoResponse,
  type UpdateSessionRequest,
} from '@lume/protocol';
import { generateSessionCode } from '@lume/shared';
import {
  ConflictException,
  GoneException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Prisma, type Session, type SessionSource } from '@prisma/client';

import { type AppConfig } from '../../common/config/app.config';
import { digestOf } from '../../common/crypto/secrets';
import { isUniqueViolation, PrismaService } from '../../common/prisma/prisma.service';

import { IceServersService } from './ice-servers.service';
import { SessionEventsService } from './session-events.service';
import { sessionNotFound, type SessionKey } from './session-key';
import { SessionTokensService } from './session-tokens.service';
import {
  hostNameOf,
  toCustomerSession,
  toSession,
  withHost,
  type SessionRow,
} from './session.presenter';

const MAX_CODE_GENERATION_RETRIES = 5;

export interface NewSession {
  organizationId: string | null;
  source: SessionSource;
  clientName?: string;
  externalRef?: string;
  /** Digest of what makes a repeated request the same request. */
  idempotencyKey: string | null;
}

/**
 * Finds who gives a session, in the transaction that opens it. What it checks
 * has to hold until then, and if it fails there is nobody and no session.
 */
export type FindHost = (
  tx: Prisma.TransactionClient,
) => Promise<Pick<Session, 'hostUserId' | 'hostName'>>;

/** A session while it is being used: opened, entered, written about and rated. */
@Injectable()
export class SessionsService {
  private readonly log = new Logger(SessionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly tokens: SessionTokensService,
    private readonly iceServers: IceServersService,
    private readonly events: SessionEventsService,
  ) {}

  /** Somebody opens a session from the panel. */
  async openBy(
    { id, organizationId }: AuthenticatedUser,
    clientName: string | undefined,
    key: string | undefined,
  ): Promise<SessionRow> {
    const session = await this.create(
      {
        organizationId,
        source: 'PANEL',
        clientName,
        idempotencyKey: key ? digestOf(`panel:${id}:${organizationId}:${key}`) : null,
      },
      async (tx) => {
        await this.assertStillIn(tx, id, organizationId);
        return { hostUserId: id, hostName: null };
      },
    );
    // A repeated request finds it as it is now: maybe over, or with somebody else.
    if (session.hostUserId !== id) {
      throw new ConflictException('Esta sesión la sigue otra persona de la empresa, desde Lume.');
    }
    this.assertOpen(session);
    return session;
  }

  /**
   * Opens a session with a code nobody else has. A repeated request gets the
   * session it opened the first time: the unique key in the database decides,
   * so it holds when both arrive at once.
   */
  async create(session: NewSession, findHost: FindHost): Promise<SessionRow> {
    const { organizationId, source, clientName, externalRef, idempotencyKey } = session;
    const pendingMs = this.config.get('sessionPendingTtlMinutes', { infer: true }) * 60_000;
    for (let attempt = 0; attempt < MAX_CODE_GENERATION_RETRIES; attempt += 1) {
      const opened = idempotencyKey && (await this.openedWith(idempotencyKey));
      if (opened) {
        return opened;
      }
      const now = new Date();
      try {
        return await this.prisma.$transaction(async (tx) =>
          tx.session.create({
            data: {
              ...(await findHost(tx)),
              code: newCode(),
              organizationId,
              source,
              clientName,
              externalRef,
              idempotencyKey,
              createdAt: now,
              expiresAt: new Date(now.getTime() + pendingMs),
              events: {
                create: {
                  id: randomUUID(),
                  at: now,
                  actor: source === 'PANEL' ? 'TECHNICIAN' : 'SYSTEM',
                  kind: 'SESSION_CREATED',
                },
              },
            },
            include: withHost,
          }),
        );
      } catch (error) {
        // Another request took the code, or the key, or was first to write down
        // the same person. The next round finds out which.
        if (!isUniqueViolation(error)) {
          throw error;
        }
        this.log.warn({ attempt }, 'something of a new session was already in use');
      }
    }
    throw new ServiceUnavailableException('Could not allocate a unique session code');
  }

  private openedWith(idempotencyKey: string): Promise<SessionRow | null> {
    return this.prisma.session.findUnique({ where: { idempotencyKey }, include: withHost });
  }

  /** Everything the technician needs to be in a session. */
  async enterAsHost(session: SessionRow): Promise<HostTokenResponse> {
    const [{ token, expiresAt }, iceServers] = await Promise.all([
      this.tokens.forHost(session),
      this.iceServers.forOnePerson(),
    ]);
    return {
      session: toSession(session),
      joinUrl: this.joinUrl(session),
      hostToken: token,
      hostTokenExpiresAt: expiresAt.toISOString(),
      iceServers,
      signalingUrl: this.config.get('lumeSignalingPublicUrl', { infer: true }),
    };
  }

  /** The address to give to the customer. */
  joinUrl({ code }: Session): string {
    return `${this.config.get('lumeClientPublicUrl', { infer: true }).replace(/\/$/, '')}/${code}`;
  }

  async getPublicInfo(code: string): Promise<SessionInfoResponse> {
    const session = await this.prisma.session.findUnique({
      where: { code },
      include: { ...withHost, organization: { select: { name: true } } },
    });
    if (!session) {
      throw sessionNotFound();
    }
    this.assertOpen(session);
    return {
      code: session.code,
      status: session.status,
      hostName: hostNameOf(session),
      organizationName: session.organization?.name ?? null,
    };
  }

  async join(code: string, input: JoinSessionRequest): Promise<JoinSessionResponse> {
    const session = await this.enterAsCustomer(code, input);
    const [join, feedback, iceServers] = await Promise.all([
      this.tokens.forCustomer(session, input.previousToken),
      this.tokens.forFeedback(session),
      this.iceServers.forOnePerson(),
    ]);
    return {
      session: toCustomerSession(session),
      joinToken: join.token,
      joinTokenExpiresAt: join.expiresAt.toISOString(),
      feedbackToken: feedback.token,
      iceServers,
      signalingUrl: this.config.get('lumeSignalingPublicUrl', { infer: true }),
    };
  }

  async update(
    { id }: Session,
    { clientName, outcome, summary, notes }: UpdateSessionRequest,
  ): Promise<void> {
    // `updateMany`, because it may have been erased since.
    await this.prisma.session.updateMany({
      where: { id },
      // An emptied field is a field without anything written in it.
      data: { clientName, outcome, summary: orNull(summary), notes: orNull(notes) },
    });
  }

  /** The customer's opinion, once. */
  async rate(
    key: SessionKey,
    ratedSessionId: string,
    { rating, comment }: RateSessionRequest,
  ): Promise<void> {
    const at = new Date();
    await this.prisma.$transaction(async (tx) => {
      const session = await tx.session.findFirst({ where: { AND: [key, { id: ratedSessionId }] } });
      if (!session) {
        throw sessionNotFound();
      }
      const { count } = await tx.session.updateMany({
        where: { id: session.id, ratedAt: null },
        data: { rating, ratingComment: orNull(comment), ratedAt: at },
      });
      if (!count) {
        throw new ConflictException('Esta sesión ya está valorada.');
      }
      await tx.sessionEvent.create({
        data: { sessionId: session.id, id: randomUUID(), at, actor: 'CUSTOMER', kind: 'RATED' },
      });
    });
  }

  /**
   * A session accepts people only while it is open AND unexpired. Expiry has
   * its own status, so that an application can tell the two apart.
   */
  assertOpen(session: Pick<Session, 'status' | 'expiresAt'>): void {
    if (session.status === 'ENDED' || session.status === 'CANCELLED') {
      throw new ConflictException('Esta sesión ya ha terminado.');
    }
    if (session.expiresAt.getTime() <= Date.now()) {
      throw new GoneException('Esta sesión ha caducado.');
    }
  }

  /**
   * Keeps whoever opens a session in their company until it exists. If they
   * are being removed at that moment, either it is ended with the rest, or
   * they are out already and do not open it.
   */
  private async assertStillIn(
    tx: Prisma.TransactionClient,
    userId: string,
    organizationId: string | null,
  ): Promise<void> {
    const found = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM "User"
      WHERE "id" = ${userId} AND "organizationId" IS NOT DISTINCT FROM ${organizationId}
      FOR SHARE`;
    if (!found.length) {
      throw new ConflictException(
        'La empresa de esta cuenta acaba de cambiar. Vuelve a intentarlo.',
      );
    }
  }

  private async enterAsCustomer(
    code: string,
    { clientName, metadata }: JoinSessionRequest,
  ): Promise<SessionRow> {
    const now = new Date();
    const maxDurationMs = this.config.get('sessionMaxDurationMinutes', { infer: true }) * 60_000;
    const changes = { clientName, metadata } satisfies Prisma.SessionUpdateManyMutationInput;
    const session = await this.prisma.$transaction(async (tx) => {
      // The state is part of each condition: an end that arrives at the same
      // time is final, and only the first arrival starts the clock.
      let { count } = await tx.session.updateMany({
        where: { code, status: 'PENDING', expiresAt: { gt: now } },
        data: {
          ...changes,
          status: 'ACTIVE',
          startedAt: now,
          expiresAt: new Date(now.getTime() + maxDurationMs),
        },
      });
      if (!count) {
        ({ count } = await tx.session.updateMany({
          where: { code, status: 'ACTIVE', expiresAt: { gt: now } },
          data: changes,
        }));
      }
      const entered = await tx.session.findUnique({ where: { code }, include: withHost });
      if (entered && count) {
        await this.events.note(tx, entered.id, {
          actor: 'CUSTOMER',
          kind: 'CUSTOMER_JOINED',
          at: now,
        });
      }
      return entered;
    });
    if (!session) {
      throw sessionNotFound();
    }
    this.assertOpen(session);
    return session;
  }
}

/** One of the codes would be read as the address of the figures. */
function newCode(): string {
  const code = generateSessionCode();
  return code === 'STATS' ? newCode() : code;
}

const orNull = (text: string | null | undefined): string | null | undefined =>
  text === undefined ? undefined : text || null;
