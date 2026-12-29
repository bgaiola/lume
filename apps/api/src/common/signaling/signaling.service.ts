import { type SessionEndedEvent, type SessionHandedOver } from '@lume/protocol';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { type AppConfig } from '../config/app.config';

/** Two attempts of a second each: somebody is waiting for the answer. */
const attempts = 2;
const attemptLimitMs = 1_000;
const healthLimitMs = 2_000;

/** What this service tells signaling, the other half of Lume, and asks it. */
@Injectable()
export class SignalingService {
  private readonly log = new Logger(SignalingService.name);

  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  /**
   * Cuts whoever is still in a session, and answers whether signaling heard.
   * It never fails: the session is over in the history already.
   */
  end(sessionId: string, reason: SessionEndedEvent['reason']): Promise<boolean> {
    return this.tell(sessionId, 'end', { reason });
  }

  /**
   * Takes the seat of whoever attended a session, for somebody else. It never
   * fails either: whoever attends it now enters with a later token, and that
   * says the same.
   */
  async handOver(sessionId: string, change: SessionHandedOver): Promise<void> {
    await this.tell(sessionId, 'hand-over', change);
  }

  private async tell(
    sessionId: string,
    order: 'end' | 'hand-over',
    body: object,
  ): Promise<boolean> {
    let failure: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const response = await fetch(this.url(`/internal/sessions/${sessionId}/${order}`), {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-lume-signaling-secret': this.config.get('signalingWebhookSecret', { infer: true }),
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(attemptLimitMs),
        });
        await response.body?.cancel();
        if (response.ok) {
          return true;
        }
        failure = `answered ${response.status}`;
        if (response.status < 500) {
          break;
        }
      } catch (error) {
        failure = String(error);
      }
    }
    this.log.error({ sessionId, order, failure }, 'signaling was not told about a session');
    return false;
  }

  async isUp(): Promise<boolean> {
    try {
      const response = await fetch(this.url('/health'), {
        signal: AbortSignal.timeout(healthLimitMs),
      });
      await response.body?.cancel();
      return response.ok;
    } catch {
      return false;
    }
  }

  private url(path: string): string {
    return this.config.get('signalingInternalUrl', { infer: true }) + path;
  }
}
