import { createHash } from 'node:crypto';

import {
  joinTokenPayloadSchema,
  sessionHostTokenPayloadSchema,
  signalingAuthSchema,
  type JoinTokenPayload,
  type SessionHostTokenPayload,
  type SignalingAuth,
  type SignalingRole,
} from '@lume/protocol';
import jwt from 'jsonwebtoken';

/** Somebody whose token has been verified, and the one session it opens. */
export interface AuthenticatedPeer {
  role: SignalingRole;
  sessionId: string;
  sessionCode: string;
  /** Who the seat belongs to: the technician, or this visit of the customer. */
  owner: string;
  /** This running copy of the app, or null when it is an older version. */
  instance: string | null;
  /** When the API gave them this token, in seconds of its own clock. */
  issuedAt: number;
}

export class SignalingAuthError extends Error {
  constructor(
    message: string,
    public readonly code: 'INVALID_TOKEN' | 'INVALID_SESSION',
  ) {
    super(message);
    this.name = 'SignalingAuthError';
  }
}

/**
 * Validate the Socket.io handshake `auth` payload and verify the bearer JWT.
 *
 * Both roles present a token that names the session inside its signature, and
 * the declared session code must match it. Nothing from the handshake is
 * trusted on its own.
 *
 * This used to be asymmetric: the client presented a session-scoped join
 * token, but the host presented a plain API access token and the session code
 * was taken at face value from the handshake. Since signup is open, anyone
 * could request a magic link for their own address, get a valid access token
 * within a minute, declare a stranger's session code, and take over the room.
 * The real technician was disconnected without notice and the customer kept
 * sharing their screen, now to the intruder. Hosts therefore present a
 * dedicated `session-host` token minted by POST /v1/sessions.
 */
export function authenticatePeer(rawAuth: unknown, jwtSecret: string): AuthenticatedPeer {
  const parsedAuth = signalingAuthSchema.safeParse(rawAuth);
  if (!parsedAuth.success) {
    throw new SignalingAuthError(
      `handshake auth payload failed validation: ${parsedAuth.error.message}`,
      'INVALID_TOKEN',
    );
  }
  const auth: SignalingAuth = parsedAuth.data;

  let raw: jwt.JwtPayload | string;
  try {
    raw = jwt.verify(auth.token, jwtSecret, { algorithms: ['HS256'] });
  } catch (e) {
    throw new SignalingAuthError(
      `JWT verification failed: ${e instanceof Error ? e.message : 'unknown'}`,
      'INVALID_TOKEN',
    );
  }

  const issuedAt = (typeof raw === 'object' && raw.iat) || 0;

  if (auth.role === 'host') {
    const parsed = sessionHostTokenPayloadSchema.safeParse(raw);
    if (!parsed.success || parsed.data.type !== 'session-host') {
      throw new SignalingAuthError('expected a session-host token for host role', 'INVALID_TOKEN');
    }
    const payload: SessionHostTokenPayload = parsed.data;
    if (payload.sessionCode !== auth.sessionCode) {
      throw new SignalingAuthError(
        'token session code does not match handshake session code',
        'INVALID_SESSION',
      );
    }
    return {
      role: 'host',
      sessionId: payload.sessionId,
      sessionCode: payload.sessionCode,
      owner: payload.sub,
      instance: auth.instance ?? null,
      issuedAt,
    };
  }

  const parsed = joinTokenPayloadSchema.safeParse(raw);
  if (!parsed.success || parsed.data.type !== 'session-join') {
    throw new SignalingAuthError('expected a session-join token for client role', 'INVALID_TOKEN');
  }
  const payload: JoinTokenPayload = parsed.data;
  if (payload.sessionCode !== auth.sessionCode) {
    throw new SignalingAuthError(
      'token session code does not match handshake session code',
      'INVALID_SESSION',
    );
  }
  return {
    role: 'client',
    sessionId: payload.sessionId,
    sessionCode: payload.sessionCode,
    // Without a participant in the token, each token is a visit of its own.
    owner: payload.participant ?? createHash('sha256').update(auth.token).digest('hex'),
    instance: auth.instance ?? null,
    issuedAt,
  };
}
