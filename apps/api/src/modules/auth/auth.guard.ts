import {
  joinTokenPayloadSchema,
  sessionTechnicianTokenPayloadSchema,
  type AuthenticatedUser,
} from '@lume/protocol';
import {
  Injectable,
  NotFoundException,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Request } from 'express';

import { bearerToken } from '../../common/http/bearer';
import { PrismaService } from '../../common/prisma/prisma.service';
import { toAuthenticatedUser } from '../users/person';

import { SignInsService } from './sign-ins.service';
import { TokensService } from './tokens.service';

/** Who is asking, once the guard has let them through. */
export type Caller =
  /** Without a sign-in when what they have is the link of one session. */
  | { kind: 'person'; user: AuthenticatedUser; signInId: string | null }
  | { kind: 'customer'; sessionId: string };

export interface RequestWithCaller extends Request<{ key?: string }> {
  caller?: Caller;
}

/**
 * Opens a route to credentials that only know one session, and only for the
 * session in its `:key`. Without it, a route takes people who have signed in
 * and nothing else, so a new one is closed to them until somebody decides.
 */
export const AlsoTakes = Reflector.createDecorator<('session-technician' | 'session-join')[]>();

/** The last events of a session arrive when the token of its customer is already over. */
const lateEventsSeconds = 10 * 60;

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly signIns: SignInsService,
    private readonly tokens: TokensService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RequestWithCaller>();
    const token = bearerToken(req);
    if (!token) {
      throw new UnauthorizedException('Missing bearer token');
    }
    req.caller =
      (await this.person(token)) ?? (await this.inOneSession(token, context, req)) ?? undefined;
    if (!req.caller) {
      throw new UnauthorizedException('Invalid or expired token');
    }
    return true;
  }

  private async person(token: string): Promise<Caller | null> {
    const person = await this.signIns.personOf(token);
    return person && { kind: 'person', ...person };
  }

  private async inOneSession(
    token: string,
    context: ExecutionContext,
    req: RequestWithCaller,
  ): Promise<Caller | null> {
    const taken = this.reflector.get(AlsoTakes, context.getHandler()) ?? [];
    const key = req.params.key ?? '';

    if (taken.includes('session-technician')) {
      const pass = await this.tokens.read(sessionTechnicianTokenPayloadSchema, token);
      if (pass) {
        onlyItsOwn(pass, key);
        return this.technician(pass);
      }
    }
    if (taken.includes('session-join')) {
      const pass = await this.tokens.read(joinTokenPayloadSchema, token, {
        clockTolerance: lateEventsSeconds,
      });
      if (pass) {
        onlyItsOwn(pass, key);
        return { kind: 'customer', sessionId: pass.sessionId };
      }
    }
    return null;
  }

  private async technician(pass: { sub: string; sessionId: string }): Promise<Caller | null> {
    const session = await this.prisma.session.findUnique({
      where: { id: pass.sessionId, hostUserId: pass.sub },
      include: { hostUser: true },
    });
    // Whoever leaves the company leaves its sessions, also with a link in hand.
    if (!session || session.hostUser.organizationId !== session.organizationId) {
      return null;
    }
    return { kind: 'person', user: toAuthenticatedUser(session.hostUser), signInId: null };
  }
}

function onlyItsOwn(pass: { sessionId: string; sessionCode: string }, key: string): void {
  if (key !== pass.sessionId && key.toUpperCase() !== pass.sessionCode) {
    throw new NotFoundException('Session not found');
  }
}
