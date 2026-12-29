import { type IceServers } from '@lume/protocol';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { type AppConfig } from '../../common/config/app.config';

import { SessionTokensService } from './session-tokens.service';

/** How two machines behind their own networks find each other, or a relay to go through. */
@Injectable()
export class IceServersService {
  private readonly log = new Logger(IceServersService.name);

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly tokens: SessionTokensService,
  ) {}

  /** Asked for each person and session, so that no two share a relay credential. */
  async forOnePerson(): Promise<IceServers> {
    const tokenId = this.config.get('cloudflareTurnTokenId', { infer: true });
    const apiToken = this.config.get('cloudflareTurnApiToken', { infer: true });
    if (tokenId && apiToken) {
      try {
        return await this.fromCloudflare(tokenId, apiToken);
      } catch (err) {
        this.log.error({ err }, 'Cloudflare Calls TURN unavailable, falling back to static config');
      }
    }
    const turnUrl = this.config.get('turnUrl', { infer: true });
    return [
      { urls: this.config.get('stunUrls', { infer: true }) },
      {
        urls: [turnUrl, `${turnUrl}?transport=tcp`],
        username: this.config.get('turnUsername', { infer: true }),
        credential: this.config.get('turnPassword', { infer: true }),
      },
    ];
  }

  /**
   * Short-lived credentials from Cloudflare Calls TURN. The long-lived API
   * token never leaves the server.
   */
  private async fromCloudflare(tokenId: string, apiToken: string): Promise<IceServers> {
    // A relayed call drops when its credential does, so it lasts what the session can.
    const ttl = Math.max(
      this.config.get('cloudflareTurnTtlSeconds', { infer: true }),
      this.tokens.longestMs / 1_000,
    );
    const response = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(tokenId)}/credentials/generate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl }),
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!response.ok) {
      throw new Error(`Cloudflare Calls TURN responded ${response.status}`);
    }
    const { iceServers } = (await response.json()) as {
      iceServers: { urls: string[]; username: string; credential: string };
    };
    const { urls, username, credential } = iceServers;
    return [{ urls, username, credential }];
  }
}
