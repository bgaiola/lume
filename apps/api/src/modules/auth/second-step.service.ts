import { createHmac, randomInt } from 'node:crypto';

import {
  secondStepTokenPayloadSchema,
  type AuthenticatedUser,
  type SecondStepSetupResponse,
  type SecondStepState,
  type SecondStepTokenPayload,
} from '@lume/protocol';
import { SESSION_CODE_ALPHABET } from '@lume/shared';
import {
  ConflictException,
  GoneException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Prisma } from '@prisma/client';

import { type AppConfig } from '../../common/config/app.config';
import { newAppSecret, stepOf } from '../../common/crypto/one-time-codes';
import { keyFor, seal, unseal } from '../../common/crypto/seal';
import { EmailService, type Notice } from '../../common/email/email.service';
import { PrismaService } from '../../common/prisma/prisma.service';

import { TokensService } from './tokens.service';

const minute = 60_000;
const ticketMs = 10 * minute;
const recoveryCodeCount = 10;
const recoveryCodeLength = 10;
/** Wrong codes in a row before the next has to wait: longer each time, up to a day. */
const triesAtOnce = 5;
const firstWaitMs = 15 * minute;
const longestWaitMs = 24 * 60 * minute;

const wrongCode = (): ConflictException =>
  new ConflictException('Ese código no es válido. Espera a que cambie y escribe el nuevo.');
const isOff = (): ConflictException =>
  new ConflictException('La verificación en dos pasos ya está desactivada.');

/** How a code turned out. */
type Outcome =
  | { result: 'off' | 'locked' | 'wrong' | 'right' }
  | { result: 'recovered'; left: number };

/** What somebody typed, and the language of the screen where they did. */
interface Written {
  code: string;
  language: Notice['language'];
}

/**
 * A code from the phone of somebody, on top of the one from their mailbox.
 * Whoever gets into their mail does not get in here.
 */
@Injectable()
export class SecondStepService {
  private readonly secret: string;
  private readonly key: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokensService,
    private readonly email: EmailService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.secret = config.get('magicLinkSecret', { infer: true });
    this.key = keyFor('lume second step', this.secret);
  }

  /** What somebody has to bring back with their code, or null when they are already in. */
  async ticketFor(userId: string): Promise<string | null> {
    if (!(await this.prisma.secondStep.count({ where: { userId } }))) {
      return null;
    }
    const payload: SecondStepTokenPayload = { sub: userId, type: 'second-step' };
    const { token } = await this.tokens.sign(payload, new Date(Date.now() + ticketMs));
    return token;
  }

  /** Whose ticket it is, once their code is right. */
  async complete(ticket: string, { code, language }: Written): Promise<string> {
    const owner = await this.tokens.read(secondStepTokenPayloadSchema, ticket);
    const outcome = owner && (await this.use(owner.sub, code));
    if (!owner || !outcome || outcome.result === 'off') {
      throw new GoneException('Sign in again from the beginning');
    }
    if (outcome.result === 'wrong') {
      throw new UnauthorizedException('Invalid second-step code');
    }
    this.refuseLocked(outcome);
    if (outcome.result === 'recovered') {
      const { email } = await this.prisma.user.findUniqueOrThrow({ where: { id: owner.sub } });
      this.email.notify({ to: email, language, what: 'recovered', left: outcome.left });
    }
    return owner.sub;
  }

  async state(userId: string): Promise<SecondStepState> {
    const found = await this.prisma.secondStep.findUnique({ where: { userId } });
    return {
      since: found?.createdAt.toISOString() ?? null,
      recoveryCodesLeft: found?.recoveryCodes.length ?? 0,
    };
  }

  /** Nothing is kept until a code proves that their application has it. */
  setUp({ email }: AuthenticatedUser): SecondStepSetupResponse {
    const secret = newAppSecret();
    const uri = new URL(`otpauth://totp/${encodeURIComponent(`Lume:${email}`)}`);
    uri.search = new URLSearchParams({ secret, issuer: 'Lume' }).toString();
    return { secret, uri: uri.toString() };
  }

  /** Answers the recovery codes. This is the only time they are told. */
  async turnOn(
    { id, email }: AuthenticatedUser,
    secret: string,
    { code, language }: Written,
  ): Promise<string[]> {
    const usedStep = stepOf(secret, code);
    if (usedStep === null) {
      throw wrongCode();
    }
    const codes = newRecoveryCodes();
    const { count } = await this.prisma.secondStep.createMany({
      data: [
        {
          userId: id,
          secret: seal(secret, this.key, id),
          recoveryCodes: this.digestsOf(id, codes),
          usedStep,
        },
      ],
      skipDuplicates: true,
    });
    if (!count) {
      throw new ConflictException('La verificación en dos pasos ya está activada.');
    }
    this.email.notify({ to: email, language, what: 'on' });
    return codes.map(easyToCopy);
  }

  /** The ones from before stop working. */
  async renewRecoveryCodes({ id }: AuthenticatedUser, { code }: Written): Promise<string[]> {
    await this.demand(id, code);
    const codes = newRecoveryCodes();
    const { count } = await this.prisma.secondStep.updateMany({
      where: { userId: id },
      data: { recoveryCodes: this.digestsOf(id, codes) },
    });
    if (!count) {
      throw isOff();
    }
    return codes.map(easyToCopy);
  }

  async turnOff({ id, email }: AuthenticatedUser, { code, language }: Written): Promise<void> {
    await this.demand(id, code);
    await this.prisma.secondStep.deleteMany({ where: { userId: id } });
    this.email.notify({ to: email, language, what: 'off' });
  }

  /** Which of them have it on. */
  async among(userIds: string[]): Promise<Set<string>> {
    const found = await this.prisma.secondStep.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true },
    });
    return new Set(found.map(({ userId }) => userId));
  }

  /** Without a code, for somebody who has lost their phone. Answers whether it was on. */
  async remove(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
    const { count } = await tx.secondStep.deleteMany({ where: { userId } });
    return count > 0;
  }

  /** For somebody already signed in, who has to show that it is them. */
  private async demand(userId: string, code: string): Promise<void> {
    const outcome = await this.use(userId, code);
    if (outcome.result === 'off') {
      throw isOff();
    }
    if (outcome.result === 'wrong') {
      throw wrongCode();
    }
    this.refuseLocked(outcome);
  }

  private refuseLocked({ result }: Outcome): void {
    if (result === 'locked') {
      throw new HttpException('Too many wrong codes', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /**
   * Uses a code up. One at a time for each person, and a wrong one is written
   * down whatever happens next.
   */
  private use(userId: string, code: string): Promise<Outcome> {
    return this.prisma.$transaction(async (tx): Promise<Outcome> => {
      await tx.$queryRaw`SELECT 1 FROM "SecondStep" WHERE "userId" = ${userId} FOR UPDATE`;
      const row = await tx.secondStep.findUnique({ where: { userId } });
      if (!row) {
        return { result: 'off' };
      }
      const change = (data: Prisma.SecondStepUpdateInput) =>
        tx.secondStep.update({ where: { userId }, data });

      // These cannot be guessed, so they never have to wait.
      if (code.length === recoveryCodeLength) {
        const [digest] = this.digestsOf(userId, [code]);
        const left = row.recoveryCodes.filter((kept) => kept !== digest);
        if (left.length === row.recoveryCodes.length) {
          return { result: 'wrong' };
        }
        await change({ recoveryCodes: left, failures: 0, lockedUntil: null });
        return { result: 'recovered', left: left.length };
      }

      if (row.lockedUntil && row.lockedUntil.getTime() > Date.now()) {
        return { result: 'locked' };
      }
      const usedStep = stepOf(unseal(row.secret, this.key, userId), code, row.usedStep);
      if (usedStep !== null) {
        await change({ usedStep, failures: 0, lockedUntil: null });
        return { result: 'right' };
      }
      const failures = row.failures + 1;
      await change({ failures, lockedUntil: waitAfter(failures) });
      return { result: 'wrong' };
    });
  }

  private digestsOf(userId: string, codes: string[]): string[] {
    return codes.map((code) =>
      createHmac('sha256', this.secret).update(`recovery:${userId}:${code}`).digest('hex'),
    );
  }
}

function waitAfter(failures: number): Date | null {
  if (failures % triesAtOnce !== 0) {
    return null;
  }
  const wait = firstWaitMs * 2 ** (failures / triesAtOnce - 1);
  return new Date(Date.now() + Math.min(wait, longestWaitMs));
}

const newRecoveryCodes = (): string[] =>
  Array.from({ length: recoveryCodeCount }, () =>
    Array.from(
      { length: recoveryCodeLength },
      () => SESSION_CODE_ALPHABET[randomInt(SESSION_CODE_ALPHABET.length)],
    ).join(''),
  );

const easyToCopy = (code: string): string => `${code.slice(0, 5)}-${code.slice(5)}`;
