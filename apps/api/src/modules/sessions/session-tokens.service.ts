import {
  joinTokenPayloadSchema,
  type JoinTokenPayload,
  type SessionFeedbackTokenPayload,
  type SessionHostTokenPayload,
  type SessionTechnicianTokenPayload,
} from '@lume/protocol';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Session } from '@prisma/client';

import { type AppConfig } from '../../common/config/app.config';
import { newSecret } from '../../common/crypto/secrets';
import { TokensService, type SignedToken } from '../auth/tokens.service';

const minute = 60_000;
const feedbackMs = 24 * 60 * minute;

/**
 * The credentials of one session. Each says which session it is for and what
 * it allows, and lasts as long as that can go on: people lose their connection
 * and come back with the same one. What cuts access before that is ending the
 * session, which signaling is told at once.
 */
@Injectable()
export class SessionTokensService {
  constructor(
    private readonly tokens: TokensService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  /** The most a session can last: waiting for somebody to the limit, and then used to the full. */
  get longestMs(): number {
    const pending = this.config.get('sessionPendingTtlMinutes', { infer: true });
    const live = this.config.get('sessionMaxDurationMinutes', { infer: true });
    return (pending + live) * minute;
  }

  /** Takes the technician's side of the connection in signaling. */
  forHost(session: Session): Promise<SignedToken> {
    const payload: SessionHostTokenPayload = {
      sub: session.hostUserId,
      type: 'session-host',
      sessionCode: session.code,
      sessionId: session.id,
      organizationId: session.organizationId,
      turn: session.turn,
    };
    return this.tokens.sign(payload, this.latestEndOf(session));
  }

  /** Opens this session, and nothing else of Lume, to its technician without signing in. */
  forTechnician(session: Session): Promise<SignedToken> {
    const payload: SessionTechnicianTokenPayload = {
      sub: session.hostUserId,
      type: 'session-technician',
      sessionCode: session.code,
      sessionId: session.id,
    };
    return this.tokens.sign(payload, this.latestEndOf(session));
  }

  /** Takes the customer's side, in the seat they had if they come back with their earlier token. */
  async forCustomer(session: Session, previousToken?: string): Promise<SignedToken> {
    const payload: JoinTokenPayload = {
      sub: `session-join:${session.id}`,
      type: 'session-join',
      sessionCode: session.code,
      sessionId: session.id,
      participant: (await this.seatIn(session, previousToken)) ?? newSecret(16),
    };
    return this.tokens.sign(payload, session.expiresAt);
  }

  /** Lets the customer say how it went, also when they do it the next morning. */
  forFeedback(session: Session): Promise<SignedToken> {
    const payload: SessionFeedbackTokenPayload = {
      sub: `session-feedback:${session.id}`,
      type: 'session-feedback',
      sessionId: session.id,
    };
    return this.tokens.sign(payload, new Date(session.expiresAt.getTime() + feedbackMs));
  }

  private async seatIn(session: Session, previousToken?: string): Promise<string | undefined> {
    const previous =
      previousToken &&
      (await this.tokens.read(joinTokenPayloadSchema, previousToken, { ignoreExpiration: true }));
    return previous && previous.sessionId === session.id ? previous.participant : undefined;
  }

  private latestEndOf({ createdAt, expiresAt }: Session): Date {
    return new Date(Math.max(createdAt.getTime() + this.longestMs, expiresAt.getTime()));
  }
}
