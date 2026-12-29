import {
  accessTokenPayloadSchema,
  type AccessTokenPayload,
  type AuthSession,
  type AuthenticatedUser,
  type LoginDevice,
} from '@lume/protocol';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type LoginSession, type Prisma, type User } from '@prisma/client';

import { type AppConfig } from '../../common/config/app.config';
import { digestOf, newSecret } from '../../common/crypto/secrets';
import { PrismaService } from '../../common/prisma/prisma.service';
import { toAuthenticatedUser } from '../users/person';

import { TokensService } from './tokens.service';

const day = 24 * 60 * 60 * 1_000;
const unusedLimitMs = 30 * day;
const totalLimitMs = 180 * day;
/** Writing down every single request would be a write for each read. */
const useNotedEveryMs = 5 * 60 * 1_000;

export interface SignedInPerson {
  user: AuthenticatedUser;
  /** Null for tokens from before sign-ins were kept. */
  signInId: string | null;
}

export interface OpenSignIn {
  session: AuthSession;
  /** To tell whether the cookie of a request belongs to it. */
  digest: string;
  expiresAt: Date;
}

/**
 * The places where each person is signed in.
 *
 * The browser keeps a secret in a cookie and the database its digest. Access
 * tokens are short and name their sign-in, which every request looks up: that
 * is what makes signing out, or being removed from a company, take effect at once.
 */
@Injectable()
export class SignInsService {
  private readonly log = new Logger(SignInsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokensService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async open(userId: string, description: string): Promise<OpenSignIn & { secret: string }> {
    const secret = newSecret();
    const now = new Date();
    const created = await this.prisma.loginSession.create({
      data: {
        digest: digestOf(secret),
        userId,
        description,
        createdAt: now,
        lastUsedAt: now,
        expiresAt: endOf(now, now),
      },
      include: { user: true },
    });
    return { ...(await this.present(created)), secret };
  }

  /** A new token for a sign-in that is still open, which counts as using it. */
  async renew(where: { id: string } | { digest: string }): Promise<OpenSignIn | null> {
    const found = await this.prisma.loginSession.findUnique({ where, include: { user: true } });
    const now = new Date();
    if (!found || !isOpen(found, now)) {
      return null;
    }
    const expiresAt = endOf(found.createdAt, now);
    const { count } = await this.noteUse(found.id, now, expiresAt);
    return count ? this.present({ ...found, expiresAt }) : null;
  }

  /** Who a token belongs to, unless it has expired or its sign-in is closed. */
  async personOf(token: string): Promise<SignedInPerson | null> {
    const payload = await this.tokens.read(accessTokenPayloadSchema, token);
    if (!payload) {
      return null;
    }
    if (!payload.sid) {
      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub, email: payload.email },
      });
      return user && { user: toAuthenticatedUser(user), signInId: null };
    }
    type Row = User &
      Pick<LoginSession, 'lastUsedAt' | 'expiresAt' | 'revokedAt'> & { since: Date };
    const [row] = await this.prisma.$queryRaw<Row[]>`
      SELECT person.*, place."lastUsedAt", place."expiresAt", place."revokedAt", place."createdAt" AS since
      FROM "LoginSession" AS place
      JOIN "User" AS person ON person."id" = place."userId"
      WHERE place."id" = ${payload.sid} AND person."id" = ${payload.sub}`;
    const now = new Date();
    if (!row || !isOpen(row, now)) {
      return null;
    }
    if (now.getTime() - row.lastUsedAt.getTime() > useNotedEveryMs) {
      this.noteUse(payload.sid, now, endOf(row.since, now)).catch((err: unknown) =>
        this.log.warn({ err }, 'could not note the use of a sign-in'),
      );
    }
    return { user: toAuthenticatedUser(row), signInId: payload.sid };
  }

  async devices(userId: string, currentId: string | null): Promise<LoginDevice[]> {
    const places = await this.prisma.loginSession.findMany({
      where: { userId, ...stillOpen() },
      orderBy: { lastUsedAt: 'desc' },
    });
    return places.map((place) => ({
      id: place.id,
      current: place.id === currentId,
      description: place.description,
      createdAt: place.createdAt.toISOString(),
      lastUsedAt: place.lastUsedAt.toISOString(),
    }));
  }

  /** Answers how many were closed. */
  async close(
    which: Pick<Prisma.LoginSessionWhereInput, 'id' | 'digest' | 'userId'>,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<number> {
    const { count } = await client.loginSession.updateMany({
      where: { ...which, ...stillOpen() },
      data: { revokedAt: new Date() },
    });
    return count;
  }

  /** Signs out the sign-in a token names. It may have expired: whoever has it wants out. */
  async closeByToken(token: string): Promise<void> {
    const payload = await this.tokens.read(accessTokenPayloadSchema, token, {
      ignoreExpiration: true,
    });
    if (payload?.sid) {
      await this.close({ id: payload.sid, userId: payload.sub });
    }
  }

  private noteUse(id: string, lastUsedAt: Date, expiresAt: Date): Promise<Prisma.BatchPayload> {
    // The condition matters: a use on its way must not reopen what was just closed.
    return this.prisma.loginSession.updateMany({
      where: { id, revokedAt: null },
      data: { lastUsedAt, expiresAt },
    });
  }

  private async present(place: LoginSession & { user: User }): Promise<OpenSignIn> {
    const { user } = place;
    const payload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      organizationId: user.organizationId,
      type: 'access',
      sid: place.id,
    };
    const { token, expiresAt } = await this.tokens.sign(
      payload,
      this.config.get('jwtAccessTtl', { infer: true }),
    );
    return {
      session: {
        user: toAuthenticatedUser(user),
        accessToken: token,
        accessTokenExpiresAt: expiresAt.toISOString(),
      },
      digest: place.digest,
      expiresAt: place.expiresAt,
    };
  }
}

const stillOpen = () => ({ revokedAt: null, expiresAt: { gt: new Date() } });

const isOpen = (place: Pick<LoginSession, 'revokedAt' | 'expiresAt'>, now: Date): boolean =>
  place.revokedAt === null && place.expiresAt > now;

const endOf = (since: Date, lastUse: Date): Date =>
  new Date(Math.min(lastUse.getTime() + unusedLimitMs, since.getTime() + totalLimitMs));
