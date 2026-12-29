import {
  type ConnectCreateSessionRequest,
  type ConnectCreateSessionResponse,
  type ConnectListSessionsQuery,
  type ConnectListSessionsResponse,
  type ConnectSession,
  type ConnectSessionResponse,
} from '@lume/protocol';
import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { type AppConfig } from '../../common/config/app.config';
import { digestOf } from '../../common/crypto/secrets';
import { isUniqueViolation, PrismaService } from '../../common/prisma/prisma.service';
import { type KnownKey } from '../organizations/api-keys.service';
import { holdTeam } from '../organizations/team-lock';
import { SessionEndingService } from '../sessions/session-ending.service';
import { SessionHistoryService } from '../sessions/session-history.service';
import { sessionNotFound } from '../sessions/session-key';
import { SessionTokensService } from '../sessions/session-tokens.service';
import { withHost, type SessionRow } from '../sessions/session.presenter';
import { SessionsService } from '../sessions/sessions.service';
import { nameOf } from '../users/person';

/** Lume as other programs use it. Everything here starts from the company of the key. */
@Injectable()
export class ConnectService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    private readonly history: SessionHistoryService,
    private readonly ending: SessionEndingService,
    private readonly tokens: SessionTokensService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async create(
    { organizationId }: KnownKey,
    { technician, clientName, externalRef }: ConnectCreateSessionRequest,
    key: string | undefined,
  ): Promise<ConnectCreateSessionResponse> {
    const idempotencyKey = key ? digestOf(`connect:${organizationId}:${key}`) : null;
    // First of all, so that repeating a request does not add anybody to the team either.
    const opened = idempotencyKey && (await this.sessions.openedWith(idempotencyKey));
    const session =
      opened ||
      (await this.sessions.create({
        hostUserId: await this.technicianIn(organizationId, technician),
        organizationId,
        source: 'CONNECT',
        clientName,
        externalRef,
        idempotencyKey,
      }));
    return this.withTechnicianLink(session);
  }

  async list(
    { organizationId }: KnownKey,
    query: ConnectListSessionsQuery,
  ): Promise<ConnectListSessionsResponse> {
    const { rows, nextCursor } = await this.history.page([{ organizationId }], query);
    return { sessions: rows.map((row) => this.present(row)), nextCursor };
  }

  async get(key: KnownKey, id: string): Promise<ConnectSessionResponse> {
    return { session: this.present(await this.find(key, id)) };
  }

  async end(key: KnownKey, id: string): Promise<ConnectSessionResponse> {
    await this.find(key, id);
    await this.ending.end(id, 'integration');
    return this.get(key, id);
  }

  async technicianLink(key: KnownKey, id: string): Promise<ConnectCreateSessionResponse> {
    const session = await this.find(key, id);
    this.sessions.assertOpen(session);
    return this.withTechnicianLink(session);
  }

  private async find({ organizationId }: KnownKey, id: string): Promise<SessionRow> {
    const session = await this.prisma.session.findFirst({
      where: { id, organizationId },
      include: withHost,
    });
    if (!session) {
      throw sessionNotFound();
    }
    return session;
  }

  /**
   * Whoever attends: somebody of the company, or somebody new, who joins it.
   * A program cannot take anybody from another company, nor bring in a person
   * who already has an account of their own. They are invited, and they decide.
   */
  private async technicianIn(
    organizationId: string,
    { email, name }: ConnectCreateSessionRequest['technician'],
  ): Promise<string> {
    const known = await this.prisma.user.findUnique({ where: { email } });
    if (known) {
      if (known.organizationId !== organizationId) {
        throw new ConflictException(
          'Esa dirección ya tiene cuenta en Lume fuera de esta empresa. Invita a esa persona desde el panel y vuelve a intentarlo cuando haya aceptado.',
        );
      }
      return known.id;
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (!(await holdTeam(tx, organizationId))) {
          throw new UnauthorizedException('Missing or invalid API key');
        }
        const { id } = await tx.user.create({
          data: { email, name, organizationId, role: 'TECHNICIAN' },
        });
        return id;
      });
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      // Another request for the same person was faster.
      return this.technicianIn(organizationId, { email, name });
    }
  }

  private async withTechnicianLink(session: SessionRow): Promise<ConnectCreateSessionResponse> {
    const { token } = await this.tokens.forTechnician(session);
    const panel = this.config.get('lumePublicUrl', { infer: true }).replace(/\/$/, '');
    return {
      session: this.present(session),
      // After the `#`, which browsers keep to themselves: it reaches no server and no log.
      technicianUrl: `${panel}/session/${session.code}#acceso=${token}`,
    };
  }

  private present(row: SessionRow): ConnectSession {
    const { startedAt, endedAt } = row;
    return {
      id: row.id,
      code: row.code,
      status: row.status,
      clientName: row.clientName,
      externalRef: row.externalRef,
      technicianName: nameOf(row.hostUser),
      customerUrl: this.sessions.joinUrl(row),
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      startedAt: startedAt?.toISOString() ?? null,
      endedAt: endedAt?.toISOString() ?? null,
      durationSeconds:
        startedAt && endedAt ? Math.round((endedAt.getTime() - startedAt.getTime()) / 1_000) : null,
      outcome: row.outcome,
      summary: row.summary,
      rating: row.rating,
    };
  }
}
