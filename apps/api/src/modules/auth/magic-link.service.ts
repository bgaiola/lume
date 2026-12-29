import { magicLinkTokenPayloadSchema, type MagicLinkTokenPayload } from '@lume/protocol';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { z } from 'zod';

import { type AppConfig } from '../../common/config/app.config';
import { digestOf, newSecret } from '../../common/crypto/secrets';

const signedLink = magicLinkTokenPayloadSchema.extend({ exp: z.number().int().positive() });

export interface AccessLink {
  email: string;
  digest: string;
  expiresAt: Date;
}

/** The token of an access message. Its key is its own, so no other token can pass for one. */
@Injectable()
export class MagicLinkService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async issue(email: string): Promise<{ token: string; link: AccessLink }> {
    const payload: MagicLinkTokenPayload = {
      sub: email,
      type: 'magic-link',
      nonce: newSecret(16),
    };
    const token = await this.jwt.signAsync(payload, {
      secret: this.config.get('magicLinkSecret', { infer: true }),
      expiresIn: this.config.get('magicLinkTtl', { infer: true }),
    });
    return { token, link: await this.verify(token) };
  }

  async verify(token: string): Promise<AccessLink> {
    let raw: unknown;
    try {
      raw = await this.jwt.verifyAsync(token, {
        secret: this.config.get('magicLinkSecret', { infer: true }),
      });
    } catch {
      throw new UnauthorizedException('Magic link is invalid or expired');
    }
    const parsed = signedLink.safeParse(raw);
    if (!parsed.success) {
      throw new UnauthorizedException('Malformed magic-link payload');
    }
    const { sub, nonce, exp } = parsed.data;
    return {
      email: sub,
      digest: digestOf(`${sub}:${nonce}`),
      expiresAt: new Date(exp * 1000),
    };
  }
}
