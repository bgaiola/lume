import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type CookieOptions, type Request, type Response } from 'express';

import { type AppConfig } from '../../common/config/app.config';

const cookieName = 'lume_session';

/**
 * The cookie that keeps somebody signed in, and the check that goes with it.
 *
 * A browser attaches cookies on its own. What tells a request of our pages
 * from one that another site makes in the visitor's name is its `Origin`.
 */
@Injectable()
export class LoginCookieService {
  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  read(req: Request): string | null {
    for (const pair of req.headers.cookie?.split(';') ?? []) {
      const [name, value] = pair.trim().split('=', 2);
      if (name === cookieName && value) {
        return value;
      }
    }
    return null;
  }

  set(res: Response, secret: string, expires: Date): void {
    const seconds = Math.ceil((expires.getTime() - Date.now()) / 1_000);
    res.cookie(cookieName, secret, { ...this.options(), maxAge: seconds * 1_000 });
  }

  clear(res: Response): void {
    res.clearCookie(cookieName, this.options());
  }

  /** True for our own pages and applications. False also when nothing says where it comes from. */
  isOurs(req: Request): boolean {
    const { origin } = req.headers;
    return (
      origin !== undefined && this.config.get('apiCorsOrigins', { infer: true }).includes(origin)
    );
  }

  /** Programs that are not browsers send no origin, and carry no cookies of anybody. */
  isAnotherSite(req: Request): boolean {
    return req.headers.origin !== undefined && !this.isOurs(req);
  }

  refuseOtherSites(req: Request): void {
    if (this.isAnotherSite(req)) {
      throw new ForbiddenException('Origin not allowed');
    }
  }

  private options(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'strict',
      // Only signing in, renewing and signing out ever read it.
      path: '/v1/auth',
      secure: this.config.get('nodeEnv', { infer: true }) === 'production',
    };
  }
}
