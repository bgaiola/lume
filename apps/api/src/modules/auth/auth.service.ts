import { createHmac, randomInt } from 'node:crypto';

import { type EmailCodeRequest, type RequestMagicLinkRequest } from '@lume/protocol';
import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Prisma, type User } from '@prisma/client';

import { type AppConfig } from '../../common/config/app.config';
import { digestOf, newSecret } from '../../common/crypto/secrets';
import { timingSafeEqualString } from '../../common/crypto/timing-safe-equal';
import { EmailService } from '../../common/email/email.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { newPersonId } from '../users/person';

import { MagicLinkService, type AccessLink } from './magic-link.service';

/** Proves that somebody reads a mailbox: with the link we send there, or with its code. */
@Injectable()
export class AuthService {
  private readonly log = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly magicLink: MagicLinkService,
    private readonly email: EmailService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  /**
   * Sends the access message. New people are welcome too: their account is
   * made when they use it. With SIGNUP_MODE=invite, whoever may not come in
   * goes through the same steps and only the message is missing, so the
   * answer does not tell who is here.
   */
  async requestAccess({ email, language }: RequestMagicLinkRequest): Promise<void> {
    const byInvitation = this.config.get('signupMode', { infer: true }) === 'invite';
    const welcome = !byInvitation || (await this.isExpected(this.prisma, email));

    const { token, link } = await this.magicLink.issue(email);
    const code = randomInt(1_000_000).toString().padStart(6, '0');
    await this.prisma.$transaction(async (tx) => {
      // Bound new guessing budgets per address even across concurrent resends.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${email}))`;
      await tx.emailLoginCode.deleteMany({ where: { expiresAt: { lte: new Date() } } });
      const requests = await tx.emailLoginCode.count({ where: { email } });
      if (requests >= 5) {
        throw new HttpException('Too many access requests', HttpStatus.TOO_MANY_REQUESTS);
      }
      const codeHash = welcome ? this.hashCode(link.digest, code) : digestOf(newSecret());
      await tx.emailLoginCode.create({ data: { ...link, codeHash } });
    });
    if (!welcome) {
      return;
    }

    const url = new URL('/auth/callback', this.config.get('lumePublicUrl', { infer: true }));
    url.searchParams.set('token', token);
    const minutes = Math.round((link.expiresAt.getTime() - Date.now()) / 60_000);
    const delivery = this.email
      .sendAccess({ to: email, language, url: url.toString(), code, minutes })
      .catch(async (error: unknown) => {
        // What never arrived does not count against asking again.
        await this.prisma.emailLoginCode.deleteMany({ where: { digest: link.digest } });
        throw error;
      });
    if (byInvitation) {
      // Waiting for it would tell the two cases apart. A failure is already in the log.
      delivery.catch((err: unknown) => this.log.warn({ err }, 'access message not sent'));
      return;
    }
    await delivery;
  }

  async completeMagicLink(token: string): Promise<User> {
    const link = await this.magicLink.verify(token);
    const user = await this.prisma.$transaction((tx) => this.claim(tx, link));
    if (!user) {
      throw new UnauthorizedException('Magic link is invalid or expired');
    }
    return user;
  }

  async completeEmailCode({ email, code }: EmailCodeRequest): Promise<User> {
    const user = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${email}))`;
      const current = await tx.emailLoginCode.findFirst({
        where: { email },
        orderBy: [{ issuedAt: 'desc' }, { digest: 'desc' }],
      });
      if (!current || current.attemptsLeft === 0 || current.expiresAt <= new Date()) {
        return null;
      }
      const matches = timingSafeEqualString(current.codeHash, this.hashCode(current.digest, code));
      await tx.emailLoginCode.update({
        where: { digest: current.digest },
        data: { attemptsLeft: matches ? 0 : current.attemptsLeft - 1 },
      });
      // Return on a miss so the transaction commits the spent attempt.
      return matches ? this.claim(tx, current) : null;
    });
    if (!user) {
      throw new UnauthorizedException('Invalid or expired email code');
    }
    return user;
  }

  private hashCode(digest: string, code: string): string {
    return createHmac('sha256', this.config.get('magicLinkSecret', { infer: true }))
      .update(`email-login:${digest}:${code}`)
      .digest('hex');
  }

  /** Uses the link up, and finds or makes the account it is for. */
  private async claim(
    tx: Prisma.TransactionClient,
    { email, digest, expiresAt }: AccessLink,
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
    // The message may be from before the invitation was withdrawn, or the door closed.
    const open = this.config.get('signupMode', { infer: true }) === 'open';
    if (!open && !(await this.isExpected(tx, email))) {
      return null;
    }
    // Somebody a program had named has an account from now on, like anybody else.
    return tx.user.upsert({
      where: { email },
      update: { guest: false },
      create: { id: newPersonId(), email },
    });
  }

  /** Whoever has an account or an invitation. A program that names somebody gives them neither. */
  private async isExpected(client: Prisma.TransactionClient, email: string): Promise<boolean> {
    const [person, invitation] = await Promise.all([
      client.user.findUnique({ where: { email, guest: false }, select: { id: true } }),
      client.invitation.findFirst({
        where: { email, expiresAt: { gt: new Date() } },
        select: { id: true },
      }),
    ]);
    return Boolean(person ?? invitation);
  }
}
