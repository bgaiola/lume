import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { SessionEndingService } from './session-ending.service';

/** How often to look for sessions that ran past their expiry. */
const SWEEP_INTERVAL_MS = 60_000;

/**
 * Closes sessions that outlived their expiry, and insists on telling signaling
 * about the ends it did not hear.
 *
 * Signaling reports a session that everybody has left, which covers the normal
 * case. This sweep covers the rest: the API restarted, signaling died
 * mid-call, a message was lost, or a customer left the tab open and walked
 * away. Without it those sessions stay ACTIVE forever, with a code that works.
 */
@Injectable()
export class SessionSweeper implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(SessionSweeper.name);
  private timer: NodeJS.Timeout | null = null;
  private sweeping = false;

  constructor(private readonly ending: SessionEndingService) {}

  onModuleInit(): void {
    // `unref` so a pending timer never holds the process open during shutdown.
    this.timer = setInterval(() => void this.tick(), SWEEP_INTERVAL_MS);
    this.timer.unref();
    void this.tick();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Exposed so a test or an operator can trigger a sweep directly. */
  async runOnce(): Promise<number> {
    try {
      const closed = await this.ending.endExpired();
      if (closed > 0) {
        this.log.log({ closed }, 'closed expired sessions');
      }
      await this.ending.insist();
      return closed;
    } catch (err) {
      // A failed sweep must never take the API down; the next tick retries.
      this.log.error({ err }, 'session sweep failed');
      return 0;
    }
  }

  /** With signaling down a long sweep can outlast the interval. One at a time is enough. */
  private async tick(): Promise<void> {
    if (this.sweeping) {
      return;
    }
    this.sweeping = true;
    await this.runOnce();
    this.sweeping = false;
  }
}
