import { createHash, randomBytes } from 'node:crypto';

import { magicLinkTokenPayloadSchema, type MagicLinkTokenPayload } from '@lume/protocol';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { z } from 'zod';

import { type AppConfig } from '../../common/config/app.config';

const signedLink = magicLinkTokenPayloadSchema.extend({ exp: z.number().int().positive() });

@Injectable()
export class MagicLinkService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async issue(email: string): Promise<string> {
    const payload: MagicLinkTokenPayload = {
      sub: email as MagicLinkTokenPayload['sub'],
      type: 'magic-link',
      nonce: randomBytes(12).toString('hex'),
    };
    return this.jwt.signAsync(payload, {
      secret: this.config.get('magicLinkSecret', { infer: true }),
      expiresIn: this.config.get('magicLinkTtl', { infer: true }),
    });
  }

  async verify(token: string) {
    let raw: unknown;
    try {
      raw = await this.jwt.verifyAsync(token, {
        secret: this.config.get('magicLinkSecret', { infer: true }),
      });
    } catch {
      throw new UnauthorizedException('Magic link is invalid or expired');
    }
    const parsed = signedLink.safeParse(raw);
    if (!parsed.success || parsed.data.type !== 'magic-link') {
      throw new UnauthorizedException('Malformed magic-link payload');
    }
    const { sub, nonce, exp } = parsed.data;
    return {
      email: sub,
      digest: createHash('sha256').update(sub + ':' + nonce).digest('hex'),
      expiresAt: new Date(exp * 1000),
    };
  }
}
