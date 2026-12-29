import {
  createSessionRequestSchema,
  emptySessionReportSchema,
  handOverSessionRequestSchema,
  joinSessionRequestSchema,
  listSessionsQuerySchema,
  rateSessionRequestSchema,
  reportSessionEventsRequestSchema,
  sessionCodeSchema,
  sessionFeedbackTokenPayloadSchema,
  updateSessionRequestSchema,
  type AuthenticatedUser,
  type CreateSessionRequest,
  type CreateSessionResponse,
  type HandOverPeopleResponse,
  type HandOverSessionRequest,
  type HostTokenResponse,
  type JoinSessionRequest,
  type JoinSessionResponse,
  type ListSessionsQuery,
  type ListSessionsResponse,
  type RateSessionRequest,
  type ReportSessionEventsRequest,
  type Session,
  type SessionDetailResponse,
  type SessionInfoResponse,
  type SessionStatsResponse,
  type UpdateSessionRequest,
} from '@lume/protocol';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { type Request } from 'express';

import { type AppConfig } from '../../common/config/app.config';
import { timingSafeEqualString } from '../../common/crypto/timing-safe-equal';
import { bearerToken } from '../../common/http/bearer';
import { IdempotencyKey } from '../../common/http/idempotency-key';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ForWholeOffice } from '../../common/throttling/rate-limit.guard';
import { AlsoTakes, AuthGuard, type Attendant, type Caller } from '../auth/auth.guard';
import { CurrentAttendant, CurrentCaller, CurrentUser } from '../auth/caller.decorators';
import { TokensService } from '../auth/tokens.service';

import { SessionAccessService } from './session-access.service';
import { SessionEndingService } from './session-ending.service';
import { SessionEventsService } from './session-events.service';
import { SessionHandoverService } from './session-handover.service';
import { SessionHistoryService } from './session-history.service';
import { SessionKeyPipe, type SessionKey } from './session-key';
import { toSession } from './session.presenter';
import { SessionsService } from './sessions.service';

/** A token that makes no sense is as good as none. It must never keep a customer out. */
const joinRequestSchema = joinSessionRequestSchema.extend({
  previousToken: joinSessionRequestSchema.shape.previousToken.catch(undefined),
});

@Controller('sessions')
export class SessionsController {
  constructor(
    private readonly sessions: SessionsService,
    private readonly access: SessionAccessService,
    private readonly history: SessionHistoryService,
    private readonly events: SessionEventsService,
    private readonly ending: SessionEndingService,
    private readonly handover: SessionHandoverService,
    private readonly tokens: TokensService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  /* ------------------------------ Signed in ------------------------------- */

  @Post()
  @UseGuards(AuthGuard)
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @IdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(createSessionRequestSchema)) { clientName }: CreateSessionRequest,
  ): Promise<CreateSessionResponse> {
    return this.sessions.enterAsHost(await this.sessions.openBy(user, clientName, key));
  }

  @Get()
  @ForWholeOffice()
  @UseGuards(AuthGuard)
  async list(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(listSessionsQuerySchema)) query: ListSessionsQuery,
  ): Promise<ListSessionsResponse> {
    const { rows, nextCursor } = await this.history.list(user, query);
    return { sessions: rows.map(toSession), nextCursor };
  }

  /** Before `:key`, or it would be read as one. */
  @Get('stats')
  @ForWholeOffice()
  @UseGuards(AuthGuard)
  stats(@CurrentUser() user: AuthenticatedUser): Promise<SessionStatsResponse> {
    return this.history.stats(user);
  }

  /* --------------- Signed in, or with the link of that session ------------- */

  @Get(':key')
  @ForWholeOffice()
  @AlsoTakes(['session-technician'])
  @UseGuards(AuthGuard)
  detail(
    @CurrentAttendant() who: Attendant,
    @Param('key', SessionKeyPipe) key: SessionKey,
  ): Promise<SessionDetailResponse> {
    return this.history.detail(who, key);
  }

  // The panel saves the notes each time whoever writes them stops to think.
  @Patch(':key')
  @ForWholeOffice()
  @AlsoTakes(['session-technician'])
  @UseGuards(AuthGuard)
  async update(
    @CurrentAttendant() who: Attendant,
    @Param('key', SessionKeyPipe) key: SessionKey,
    @Body(new ZodValidationPipe(updateSessionRequestSchema)) body: UpdateSessionRequest,
  ): Promise<SessionDetailResponse> {
    await this.sessions.update(await this.access.toManage(who, key), body);
    return this.history.detail(who, key);
  }

  @Post(':key/end')
  @AlsoTakes(['session-technician'])
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async end(
    @CurrentAttendant() who: Attendant,
    @Param('key', SessionKeyPipe) key: SessionKey,
  ): Promise<{ session: Session }> {
    const { id } = await this.access.toManage(who, key);
    await this.ending.end(id, 'technician');
    return { session: toSession(await this.access.toRead(who, key)) };
  }

  /** To enter a session one has open, or come back to it, with the same code the customer has. */
  @Post(':key/host-token')
  @AlsoTakes(['session-technician'])
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async hostToken(
    @CurrentAttendant() who: Attendant,
    @Param('key', SessionKeyPipe) key: SessionKey,
  ): Promise<HostTokenResponse> {
    const session = await this.access.toHost(who, key);
    this.sessions.assertOpen(session);
    return this.sessions.enterAsHost(session);
  }

  /** Who could go on with it. Deciding that takes an account: a link is only for being there. */
  @Get(':key/hand-over')
  @UseGuards(AuthGuard)
  whoCanGoOn(
    @CurrentUser() user: AuthenticatedUser,
    @Param('key', SessionKeyPipe) key: SessionKey,
  ): Promise<HandOverPeopleResponse> {
    return this.handover.people(user, key);
  }

  @Post(':key/hand-over')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async handOver(
    @CurrentUser() user: AuthenticatedUser,
    @Param('key', SessionKeyPipe) key: SessionKey,
    @Body(new ZodValidationPipe(handOverSessionRequestSchema)) { userId }: HandOverSessionRequest,
  ): Promise<SessionDetailResponse> {
    await this.handover.handOver(user, key, userId);
    return this.history.detail({ kind: 'person', user, signInId: '' }, key);
  }

  // Both ends report in bursts.
  @Post(':key/events')
  @ForWholeOffice()
  @AlsoTakes(['session-technician', 'session-join'])
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async report(
    @CurrentCaller() caller: Caller,
    @Param('key', SessionKeyPipe) key: SessionKey,
    @Body(new ZodValidationPipe(reportSessionEventsRequestSchema))
    { events }: ReportSessionEventsRequest,
  ): Promise<{ accepted: number }> {
    if (caller.kind === 'customer') {
      return { accepted: await this.events.report(caller.sessionId, 'CUSTOMER', events) };
    }
    const { id, until } = await this.access.toReport(caller, key);
    return { accepted: await this.events.report(id, 'TECHNICIAN', events, until) };
  }

  /* ---------------------------- Internal ---------------------------------- */

  /**
   * Called by the signaling service when nobody has come back to a room, so
   * the session is closed then rather than lingering until the sweep.
   *
   * Authenticated with a shared secret rather than a user token: the caller is
   * a service, not a person. Compared in constant time so the secret cannot be
   * recovered by timing the responses.
   */
  @Post('internal/ended')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ short: { ttl: 1_000, limit: 50 }, medium: { ttl: 60_000, limit: 600 } })
  async internalEnded(
    @Headers('x-lume-signaling-secret') secret: string | undefined,
    @Body() body: unknown,
  ): Promise<void> {
    const expected = this.config.get('signalingWebhookSecret', { infer: true });
    if (!secret || !timingSafeEqualString(secret, expected)) {
      throw new UnauthorizedException('Invalid signaling secret');
    }
    const { sessionId, since } = emptySessionReportSchema.parse(body);
    await this.ending.endEmpty(sessionId, since ?? new Date());
  }

  /* ------------------------------ Public ---------------------------------- */

  // Tighter than the global budget: this is the route an attacker would use
  // to sweep the 5-character code space looking for live sessions.
  @Throttle({ short: { ttl: 1_000, limit: 2 }, medium: { ttl: 60_000, limit: 10 } })
  @Get(':code/info')
  async info(
    @Param('code', new ZodValidationPipe(sessionCodeSchema)) code: string,
  ): Promise<SessionInfoResponse> {
    return this.sessions.getPublicInfo(code);
  }

  // Tightest budget in the app: every successful join mints Cloudflare TURN
  // credentials that we pay for by the GB.
  @Throttle({ short: { ttl: 1_000, limit: 1 }, medium: { ttl: 60_000, limit: 5 } })
  @Post(':code/join')
  @HttpCode(HttpStatus.OK)
  async join(
    @Param('code', new ZodValidationPipe(sessionCodeSchema)) code: string,
    @Body(new ZodValidationPipe(joinRequestSchema)) body: JoinSessionRequest,
  ): Promise<JoinSessionResponse> {
    return this.sessions.join(code, body);
  }

  /** With the token that joining gave: whoever was there, and nobody else, says how it went. */
  @Post(':code/rating')
  @HttpCode(HttpStatus.NO_CONTENT)
  async rate(
    @Req() req: Request,
    @Param('code', SessionKeyPipe) key: SessionKey,
    @Body(new ZodValidationPipe(rateSessionRequestSchema)) body: RateSessionRequest,
  ): Promise<void> {
    const token = bearerToken(req);
    const pass = token && (await this.tokens.read(sessionFeedbackTokenPayloadSchema, token));
    if (!pass) {
      throw new UnauthorizedException('Invalid or expired token');
    }
    await this.sessions.rate(key, pass.sessionId, body);
  }
}
