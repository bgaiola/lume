import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Prisma } from '@prisma/client';

import { type AppConfig } from '../../common/config/app.config';
import { PrismaService } from '../../common/prisma/prisma.service';
import { erasedDomain } from '../users/person';

/** Any number, as long as nothing else in this database uses it. */
export const retentionLock = 20_270_101;

const everyMs = 24 * 60 * 60_000;
const batch = 500;
const batchLimitMs = 60_000;
/** How long the traces of signing in are kept. */
const accessMonths = 12;

/**
 * Forgets what is too old to be kept: sessions with all that happened in them,
 * and the traces of signing in. In small pieces, so that nobody working at the
 * time notices, and in one instance at a time.
 */
@Injectable()
export class RetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(RetentionService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.runOnce(), everyMs);
    this.timer.unref();
    void this.runOnce();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Answers how many sessions were erased. */
  async runOnce(): Promise<number> {
    const months = this.config.get('sessionRetentionMonths', { infer: true });
    let erased = 0;
    try {
      let count: number | null;
      do {
        count = await this.alone((tx) => this.forgetSessions(tx, monthsAgo(months)));
        erased += count ?? 0;
      } while (count === batch);
      // Whoever has the lock goes on to the end. Another turn here would only get in its way.
      if (count !== null) {
        await this.alone((tx) => this.forgetAccesses(tx, monthsAgo(accessMonths)));
      }
      if (erased) {
        this.log.log({ erased, months }, 'erased the sessions that were too old');
      }
    } catch (err) {
      this.log.error({ err }, 'could not erase what is too old, the next run will');
    }
    return erased;
  }

  /** Runs one piece, or answers null while another instance is at it. */
  private alone<T>(piece: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T | null> {
    return this.prisma.$transaction(
      async (tx) => {
        const [lock] = await tx.$queryRaw<[{ free: boolean }]>`
          SELECT pg_try_advisory_xact_lock(${retentionLock}) AS free`;
        return lock.free ? piece(tx) : null;
      },
      { timeout: batchLimitMs },
    );
  }

  private async forgetSessions(tx: Prisma.TransactionClient, before: Date): Promise<number> {
    const old = await tx.session.findMany({
      where: { createdAt: { lt: before }, status: { in: ['ENDED', 'CANCELLED'] } },
      select: { id: true },
      take: batch,
    });
    // The record of a session only goes where the database is told so.
    await tx.$executeRaw`SET LOCAL lume.erase = 'on'`;
    const { count } = await tx.session.deleteMany({
      where: { id: { in: old.map(({ id }) => id) } },
    });
    return count;
  }

  private async forgetAccesses(tx: Prisma.TransactionClient, before: Date): Promise<void> {
    await tx.loginSession.deleteMany({ where: { createdAt: { lt: before } } });
    // A way in that no longer opens anything has no reason to keep an address here.
    const expired = { where: { expiresAt: { lt: new Date() } } };
    await tx.usedMagicLink.deleteMany(expired);
    await tx.emailLoginCode.deleteMany(expired);
    await tx.invitation.deleteMany(expired);
    // Whoever erased their account, or never had one, is only here for the sessions they gave.
    await tx.user.deleteMany({
      where: {
        OR: [{ email: { endsWith: erasedDomain } }, { guest: true }],
        sessions: { none: {} },
      },
    });
  }
}

function monthsAgo(months: number): Date {
  const date = new Date();
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() - months);
  if (date.getUTCDate() !== day) {
    // There is no 31 February. Stay at its last day: never erase a day early.
    date.setUTCDate(0);
  }
  return date;
}
