import {
  createParamDecorator,
  Injectable,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import { type Request } from 'express';

import { type AppConfig } from '../../common/config/app.config';
import { bearerToken } from '../../common/http/bearer';
import { RateLimitGuard } from '../../common/throttling/rate-limit.guard';
import { ApiKeysService, type KnownKey } from '../organizations/api-keys.service';

interface RequestWithKey extends Request {
  apiKey?: KnownKey | null;
}

/**
 * Lets in programs with the key of a company, and counts their requests by
 * key: several customers' programs may call from the address of one provider,
 * and one program from many. What comes without a valid key counts by address.
 */
@Injectable()
export class ApiKeyGuard extends RateLimitGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    reflector: Reflector,
    config: ConfigService<AppConfig, true>,
    private readonly apiKeys: ApiKeysService,
  ) {
    super(options, storage, reflector, config);
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RequestWithKey>();
    const secret = bearerToken(req);
    req.apiKey = secret ? await this.apiKeys.identify(secret) : null;
    await super.canActivate(context);
    if (!req.apiKey) {
      throw new UnauthorizedException('Missing or invalid API key');
    }
    return true;
  }

  protected override shouldSkip(): Promise<boolean> {
    return Promise.resolve(false);
  }

  protected override getTracker(req: RequestWithKey): Promise<string> {
    return req.apiKey ? Promise.resolve(`key:${req.apiKey.id}`) : super.getTracker(req);
  }
}

/** The key of the request, on routes behind {@link ApiKeyGuard}. */
export const CurrentKey = createParamDecorator(
  (_: unknown, context: ExecutionContext): KnownKey => {
    const { apiKey } = context.switchToHttp().getRequest<RequestWithKey>();
    if (!apiKey) {
      throw new Error('This route needs ApiKeyGuard to know whose key it is');
    }
    return apiKey;
  },
);
