import {
  type ConnectCreateSessionRequest,
  type ConnectCreateSessionResponse,
  type ConnectListSessionsQuery,
  type ConnectListSessionsResponse,
  type ConnectSession,
  type ConnectSessionResponse,
} from '@lume/protocol';
import { ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Prisma, type User } from '@prisma/client';

import { type AppConfig } from '../../common/config/app.config';
import { digestOf } from '../../common/crypto/secrets';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ApiKeysService, type KnownKey } from '../organizations/api-keys.service';
import { SessionEndingService } from '../sessions/session-ending.service';
import { SessionHistoryService } from '../sessions/session-history.service';
import { sessionNotFound } from '../sessions/session-key';
import { SessionTokensService } from '../sessions/session-tokens.service';
import { hostNameOf, withHost, type SessionRow } from '../sessions/session.presenter';
import { SessionsService } from '../sessions/sessions.service';
import { newPersonId } from '../users/person';

/** Lume as other programs use it. Everything here starts from the company of the key. */
@Injectable()
export class ConnectService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly apiKeys: ApiKeysService,
    private readonly sessions: SessionsService,
    private readonly history: SessionHistoryService,
    private readonly ending: SessionEndingService,
    private readonly tokens: SessionTokensService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async create(
    key: KnownKey,
    { technician, clientName, externalRef }: ConnectCreateSessionRequest,
    repeatable: string | undefined,
  ): Promise<ConnectCreateSessionResponse> {
    const { organizationId } = key;
    const session = await this.sessions.create(
      {
        organizationId,
        source: 'CONNECT',
        clientName,
        externalRef,
        idempotencyKey: repeatable ? digestOf(`connect:${organizationId}:${repeatable}`) : null,
      },
      (tx) => this.technicianFor(tx, key, technician),
    );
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
   * Whoever attends. A program may name anybody, because it does nothing to
   * them: in this company, in another one or in none, there they stay. Nor does
   * it find out who they are. The name on the session is the one it gave,
   * unless they are in its company, which already knows how they are called.
   */
  private async technicianFor(
    tx: Prisma.TransactionClient,
    key: KnownKey,
    { email, name }: ConnectCreateSessionRequest['technician'],
  ): Promise<{ hostUserId: string; hostName: string | null }> {
    await this.apiKeys.hold(tx, key);
    // Kept as well: whoever is erasing their account at this moment does it before or after.
    const [known] = await tx.$queryRaw<Pick<User, 'id' | 'organizationId'>[]>`
      SELECT "id", "organizationId" FROM "User" WHERE "email" = ${email} FOR KEY SHARE`;
    const { id, organizationId } =
      known ?? (await tx.user.create({ data: { id: newPersonId(), email, name, guest: true } }));
    return { hostUserId: id, hostName: organizationId === key.organizationId ? null : name };
  }

  private async withTechnicianLink(session: SessionRow): Promise<ConnectCreateSessionResponse> {
    // The program would give it to whoever it named, and somebody else attends it now.
    if (
      await this.prisma.sessionEvent.count({
        where: { sessionId: session.id, kind: 'HANDED_OVER' },
      })
    ) {
      throw new ConflictException('Esta sesión la sigue otra persona de la empresa, desde Lume.');
    }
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
      technicianName: hostNameOf(row),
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
