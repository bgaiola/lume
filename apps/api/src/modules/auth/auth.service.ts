import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

import {
  accessTokenPayloadSchema,
  type AccessTokenPayload,
  type AuthSession,
  type AuthenticatedUser,
  type RequestMagicLinkRequest,
  type EmailCodeRequest,
} from '@lume/protocol';
import { HttpException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Prisma, User } from '@prisma/client';

import { type AppConfig } from '../../common/config/app.config';
import { PrismaService } from '../../common/prisma/prisma.service';

import { EmailService } from './email.service';
import { MagicLinkService } from './magic-link.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly magicLink: MagicLinkService,
    private readonly email: EmailService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async requestMagicLink(input: RequestMagicLinkRequest): Promise<void> {
    const { email } = input;

    // We always create the user lazily on the first magic-link click
    // (in completeMagicLink). Sending the email even if the user does
    // not exist yet is intentional: it doubles as the sign-up path.
    const token = await this.magicLink.issue(email);

    const callbackUrl = new URL(
      '/auth/callback',
      this.config.get('lumePublicUrl', { infer: true }),
    );
    callbackUrl.searchParams.set('token', token);

    const { digest, expiresAt } = await this.magicLink.verify(token);
    const code = randomInt(1_000_000).toString().padStart(6, '0');
    const codeHash = this.hashCode(digest, code);
    await this.prisma.$transaction(async (tx) => {
      // Bound new guessing budgets per address even across concurrent resends.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${email}))`;
      const now = new Date();
      await tx.emailLoginCode.deleteMany({ where: { expiresAt: { lte: now } } });
      const requests = await tx.emailLoginCode.count({ where: { email } });
      if (requests >= 5) {
        throw new HttpException('Too many access requests', HttpStatus.TOO_MANY_REQUESTS);
      }
      await tx.emailLoginCode.create({ data: { digest, email, codeHash, expiresAt } });
    });
    try {
      await this.email.sendMagicLink({ to: email, url: callbackUrl.toString(), code });
    } catch (error) {
      await this.prisma.emailLoginCode.deleteMany({ where: { digest } });
      throw error;
    }
  }

  async completeMagicLink(token: string): Promise<AuthSession> {
    const link = await this.magicLink.verify(token);
    const user = await this.prisma.$transaction((tx) => this.claimLogin(tx, link));
    if (!user) {
      throw new UnauthorizedException('Magic link is invalid or expired');
    }
    return this.createSession(user);
  }

  async completeEmailCode({ email, code }: EmailCodeRequest): Promise<AuthSession> {
    const user = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${email}))`;
      const current = await tx.emailLoginCode.findFirst({
        where: { email },
        orderBy: [{ issuedAt: 'desc' }, { digest: 'desc' }],
      });
      if (!current || current.attemptsLeft === 0 || current.expiresAt <= new Date()) {
        return null;
      }
      const matches = timingSafeEqual(
        Buffer.from(current.codeHash, 'hex'),
        Buffer.from(this.hashCode(current.digest, code), 'hex'),
      );
      await tx.emailLoginCode.update({
        where: { digest: current.digest },
        data: { attemptsLeft: matches ? 0 : current.attemptsLeft - 1 },
      });
      // Return on a miss so the transaction commits the spent attempt.
      return matches ? this.claimLogin(tx, current) : null;
    });
    if (!user) {
      throw new UnauthorizedException('Invalid or expired email code');
    }
    return this.createSession(user);
  }

  private hashCode(digest: string, code: string): string {
    return createHmac('sha256', this.config.get('magicLinkSecret', { infer: true }))
      .update(`email-login:${digest}:${code}`)
      .digest('hex');
  }

  private async claimLogin(
    tx: Prisma.TransactionClient,
    { email, digest, expiresAt }: { email: string; digest: string; expiresAt: Date },
  ): Promise<User | null> {
    if (expiresAt <= new Date()) {
      return null;
    }
    const claimed = await tx.usedMagicLink.createMany({
      data: [{ digest, expiresAt }],
      skipDuplicates: true,
    });
    if (!claimed.count) {
      return null;
    }
    await tx.usedMagicLink.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    return tx.user.upsert({ where: { email }, update: {}, create: { email } });
  }

  private async createSession(user: User): Promise<AuthSession> {
    const accessTokenPayload: AccessTokenPayload = accessTokenPayloadSchema.parse({
      sub: user.id,
      email: user.email,
      organizationId: user.organizationId,
      type: 'access',
    });

    const accessTtl = this.config.get('jwtAccessTtl', { infer: true });
    const accessToken = await this.jwt.signAsync(accessTokenPayload);
    const expiresAt = new Date(Date.now() + parseTtlMs(accessTtl));

    return {
      user: this.toAuthenticatedUser(user),
      accessToken,
      accessTokenExpiresAt: expiresAt.toISOString() as AuthSession['accessTokenExpiresAt'],
    };
  }

  async verifyAccessToken(token: string): Promise<AuthenticatedUser> {
    let raw: unknown;
    try {
      raw = await this.jwt.verifyAsync(token);
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
    const parsed = accessTokenPayloadSchema.safeParse(raw);
    if (!parsed.success || parsed.data.type !== 'access') {
      throw new UnauthorizedException('Malformed token payload');
    }

    const user = await this.prisma.user.findUnique({ where: { id: parsed.data.sub } });
    if (!user) {
      throw new UnauthorizedException('User no longer exists');
    }
    return this.toAuthenticatedUser(user);
  }

  private toAuthenticatedUser(user: {
    id: string;
    email: string;
    name: string | null;
    avatarUrl: string | null;
    organizationId: string | null;
    createdAt: Date;
  }): AuthenticatedUser {
    return {
      id: user.id as AuthenticatedUser['id'],
      email: user.email as AuthenticatedUser['email'],
      name: user.name,
      avatarUrl: user.avatarUrl,
      organizationId: user.organizationId as AuthenticatedUser['organizationId'],
      createdAt: user.createdAt.toISOString() as AuthenticatedUser['createdAt'],
    };
  }
}

/**
 * Best-effort conversion from a `1h` / `15m` / `30d` style TTL to ms.
 * Used purely to compute the `expiresAt` field returned to the client.
 */
function parseTtlMs(ttl: string): number {
  const match = /^(\d+)([smhd])$/.exec(ttl.trim());
  if (!match) {
    return 15 * 60 * 1000;
  }
  const value = Number(match[1]);
  const unit = match[2];
  switch (unit) {
    case 's':
      return value * 1000;
    case 'm':
      return value * 60 * 1000;
    case 'h':
      return value * 60 * 60 * 1000;
    case 'd':
      return value * 24 * 60 * 60 * 1000;
    default:
      return 15 * 60 * 1000;
  }
}
