import { Injectable, ServiceUnavailableException, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { type AppConfig } from './common/config/app.config';
import { PrismaService } from './common/prisma/prisma.service';
import { SignalingService } from './common/signaling/signaling.service';

const databaseLimitMs = 2_500;
const askSignalingEveryMs = 15_000;

export interface Health {
  /** `degraded`: this service answers, but something it needs does not. */
  status: 'ok' | 'degraded';
  service: 'lume-api';
  release: string;
  database: 'ok';
  signaling: 'ok' | 'unreachable';
  relay: 'cloudflare' | 'static';
  email: 'configured' | 'missing';
  timestamp: string;
}

/**
 * Whether the API can serve, for the deploy and the monitor. Without its
 * database it cannot. Without signaling it still can, and restarting it would
 * not bring signaling back, so that is said and not treated as a failure.
 */
@Injectable()
export class HealthService implements OnModuleInit {
  private signaling: Promise<boolean> = Promise.resolve(false);
  private signalingAskedAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly signalingService: SignalingService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  onModuleInit(): void {
    this.askSignaling();
  }

  async check(): Promise<Health> {
    const [signaling] = await Promise.all([this.lastFromSignaling(), this.assertDatabase()]);
    const cloudflare =
      this.config.get('cloudflareTurnTokenId', { infer: true }) &&
      this.config.get('cloudflareTurnApiToken', { infer: true });
    return {
      status: signaling ? 'ok' : 'degraded',
      service: 'lume-api',
      release: this.config.get('release', { infer: true }),
      database: 'ok',
      signaling: signaling ? 'ok' : 'unreachable',
      relay: cloudflare ? 'cloudflare' : 'static',
      email: this.config.get('resendApiKey', { infer: true }) ? 'configured' : 'missing',
      timestamp: new Date().toISOString(),
    };
  }

  /** The last answer. When it is old, a new one is asked for, and the next caller gets it. */
  private lastFromSignaling(): Promise<boolean> {
    const last = this.signaling;
    if (Date.now() - this.signalingAskedAt > askSignalingEveryMs) {
      this.askSignaling();
    }
    return last;
  }

  private askSignaling(): void {
    this.signalingAskedAt = Date.now();
    this.signaling = this.signalingService.isUp();
  }

  private async assertDatabase(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.prisma.$queryRaw`SELECT 1`,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Database timeout')), databaseLimitMs);
        }),
      ]);
    } catch {
      throw new ServiceUnavailableException('Database unavailable');
    } finally {
      clearTimeout(timer);
    }
  }
}
