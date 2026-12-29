import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { type z } from 'zod';

import { type AppConfig } from '../../common/config/app.config';

export interface SignedToken {
  token: string;
  expiresAt: Date;
}

/**
 * The only place where the tokens of the API are signed and read.
 *
 * All of them share one key, so what a token is for is written inside it. A
 * reader always says which kind it expects, through a schema with its `type`,
 * and any other kind is as good as no token.
 */
@Injectable()
export class TokensService {
  constructor(private readonly jwt: JwtService) {}

  /** `end` is an instant, or a time such as `8h`. */
  async sign(
    payload: { type: string },
    end: Date | AppConfig['jwtAccessTtl'],
  ): Promise<SignedToken> {
    const token =
      typeof end === 'string'
        ? await this.jwt.signAsync(payload, { expiresIn: end })
        : await this.jwt.signAsync({ ...payload, exp: Math.floor(end.getTime() / 1_000) });
    // Tokens count in whole seconds. What is told has to be what is signed.
    const { exp } = this.jwt.decode<{ exp: number }>(token);
    return { token, expiresAt: new Date(exp * 1_000) };
  }

  /** What the token says, or null when it is not a valid one of that kind. */
  async read<T>(
    kind: z.ZodType<T>,
    token: string,
    options: { ignoreExpiration?: boolean; clockTolerance?: number } = {},
  ): Promise<T | null> {
    try {
      const payload: unknown = await this.jwt.verifyAsync(token, options);
      return kind.safeParse(payload).data ?? null;
    } catch {
      return null;
    }
  }
}
