import { isIPv6 } from 'node:net';

import { Injectable, type ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  Throttle,
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  type ThrottlerRequest,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import { type Request } from 'express';

import { type AppConfig } from '../config/app.config';

/** Marks a controller that counts by who calls, with a guard of its own, and not by address. */
export const CountsByCaller = Reflector.createDecorator<true>();

/**
 * For what the panel asks by itself, when it opens and while people work. A
 * whole office may do it at the same time from one address, and that is what
 * the limits count.
 */
export const ForWholeOffice = (): ReturnType<typeof Throttle> =>
  Throttle({ short: { ttl: 1_000, limit: 20 }, medium: { ttl: 60_000, limit: 600 } });

/** Global rate limit, by route and address. */
@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    reflector: Reflector,
    protected readonly config: ConfigService<AppConfig, true>,
  ) {
    super(options, storage, reflector);
  }

  protected override shouldSkip(context: ExecutionContext): Promise<boolean> {
    return Promise.resolve(Boolean(this.reflector.get(CountsByCaller, context.getClass())));
  }

  protected override getTracker(req: Request): Promise<string> {
    return Promise.resolve(networkOf(req.ip ?? 'unknown'));
  }

  protected override handleRequest(request: ThrottlerRequest): Promise<boolean> {
    return super.handleRequest({ ...request, limit: this.scaled(request.limit) });
  }

  protected scaled(limit: number): number {
    return Math.max(1, Math.round(limit * this.config.get('rateLimitFactor', { infer: true })));
  }
}

/**
 * With IPv6 every home has 2^64 addresses to itself, and could use a new one
 * for each request. What counts there is the network, its first four groups.
 */
function networkOf(address: string): string {
  if (!isIPv6(address) || address.includes('.')) {
    return address;
  }
  const [start = [], end = []] = address
    .split('::')
    .map((side) => side.split(':').filter((group) => group !== ''));
  const zeros = Array<string>(8 - start.length - end.length).fill('0');
  return [...start, ...zeros, ...end].slice(0, 4).join(':');
}
