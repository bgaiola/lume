import { cuidSchema, sessionCodeSchema } from './common';
import { z } from './zod';

/**
 * Wire-level contracts for the Socket.io signaling service.
 *
 * The schemas live here so both the server (services/signaling) and the
 * browser SDK (packages/webrtc) validate every payload against the same source
 * of truth. Installed applications carry an older copy: new events are ignored
 * by them, and new fields have to be optional.
 */

/* -------------------------------------------------------------------------- */
/*  Roles                                                                      */
/* -------------------------------------------------------------------------- */

export const signalingRoleSchema = z.enum(['host', 'client']);
export type SignalingRole = z.infer<typeof signalingRoleSchema>;

/* -------------------------------------------------------------------------- */
/*  Handshake auth payload (sent in Socket.io `auth` field)                    */
/* -------------------------------------------------------------------------- */

export const signalingAuthSchema = z.object({
  role: signalingRoleSchema,
  token: z.string().min(10),
  sessionCode: sessionCodeSchema,
  /**
   * Random name of this running copy of the SDK. It stays the same while a
   * page reconnects and changes when it is reloaded, which tells the other end
   * whether the existing peer connection is still worth keeping. Applications
   * from before it existed do not send it, and cannot resume.
   */
  instance: z.string().min(8).max(64).optional(),
});
export type SignalingAuth = z.infer<typeof signalingAuthSchema>;

/* -------------------------------------------------------------------------- */
/*  Server -> client events                                                    */
/* -------------------------------------------------------------------------- */

export const peerJoinedEventSchema = z.object({
  role: signalingRoleSchema,
  socketId: z.string(),
  sessionId: cuidSchema,
  /** The other end's running copy. Absent when it is an older application. */
  instance: z.string().optional(),
  /** Stays the same while it is the same person, whatever device or page they use. */
  visit: z.string().optional(),
});
export type PeerJoinedEvent = z.infer<typeof peerJoinedEventSchema>;

export const peerLeftEventSchema = z.object({
  role: signalingRoleSchema,
  socketId: z.string(),
  /**
   * Left on purpose, never came back after its connection dropped, or is a
   * technician who has handed the session over and has somebody else coming.
   */
  reason: z.enum(['left', 'timeout', 'handed-over']).optional(),
});
export type PeerLeftEvent = z.infer<typeof peerLeftEventSchema>;

/**
 * The other end lost its connection to the service. Its seat is kept for
 * `graceSeconds`. The picture may well keep moving: media does not pass
 * through here.
 */
export const peerAwayEventSchema = z.object({
  role: signalingRoleSchema,
  socketId: z.string(),
  graceSeconds: z.number().int().positive(),
});
export type PeerAwayEvent = z.infer<typeof peerAwayEventSchema>;

/** The session is over for everyone in it. */
export const sessionEndedEventSchema = z.object({
  reason: z.enum(['technician', 'expired']),
});
export type SessionEndedEvent = z.infer<typeof sessionEndedEventSchema>;

/** What the service tells the API about a session nobody came back to. */
export const emptySessionReportSchema = z.object({
  sessionId: cuidSchema,
  /** When the last one left. */
  since: z.coerce.date().optional(),
});
export type EmptySessionReport = z.infer<typeof emptySessionReportSchema>;

/**
 * What the API tells the service when somebody else attends a session. `turn`
 * is how many times it has changed hands. The tokens to enter carry theirs.
 */
export const sessionHandedOverSchema = z.object({
  to: cuidSchema,
  turn: z.number().int().positive(),
});
export type SessionHandedOver = z.infer<typeof sessionHandedOverSchema>;

export const signalingErrorEventSchema = z.object({
  code: z.enum([
    'INVALID_TOKEN',
    'INVALID_SESSION',
    'SESSION_FULL',
    'SESSION_ENDED',
    'REPLACED',
    'HANDED_OVER',
    'PEER_NOT_FOUND',
    'MALFORMED',
    'INTERNAL',
  ]),
  message: z.string(),
});
export type SignalingErrorEvent = z.infer<typeof signalingErrorEventSchema>;

/* -------------------------------------------------------------------------- */
/*  WebRTC negotiation messages                                                */
/* -------------------------------------------------------------------------- */

/**
 * Everything here has a limit, because the service holds it until the other
 * end takes it. A browser writes some ten kilobytes in the largest one.
 */
const socketId = z.string().max(64);

export const sdpDescriptionSchema = z.object({
  type: z.enum(['offer', 'answer', 'pranswer', 'rollback']),
  sdp: z.string().max(64 * 1024),
});
export type SdpDescription = z.infer<typeof sdpDescriptionSchema>;

export const sdpMessageSchema = z.object({
  to: socketId,
  from: socketId,
  description: sdpDescriptionSchema,
  /** Pairs an answer with its offer, so a late answer to a dropped offer is ignored. */
  negotiation: z.string().max(64).optional(),
});
export type SdpMessage = z.infer<typeof sdpMessageSchema>;

export const iceCandidateSchema = z.object({
  candidate: z.string().max(2_048),
  sdpMid: z.string().max(64).nullable(),
  sdpMLineIndex: z.number().int().nullable(),
  usernameFragment: z.string().max(256).nullable().optional(),
});
export type IceCandidate = z.infer<typeof iceCandidateSchema>;

export const iceCandidateMessageSchema = z.object({
  to: socketId,
  from: socketId,
  candidate: iceCandidateSchema.nullable(),
});
export type IceCandidateMessage = z.infer<typeof iceCandidateMessageSchema>;

/* -------------------------------------------------------------------------- */
/*  Event name catalog                                                         */
/* -------------------------------------------------------------------------- */

export const SIGNALING_EVENTS = {
  peerJoined: 'peer:joined',
  peerLeft: 'peer:left',
  peerAway: 'peer:away',
  sessionEnded: 'session:ended',
  sdp: 'webrtc:sdp',
  ice: 'webrtc:ice',
  /** Asks the service to answer, to find out whether the connection still works. */
  check: 'lume:check',
  error: 'lume:error',
} as const;
export type SignalingEventName = (typeof SIGNALING_EVENTS)[keyof typeof SIGNALING_EVENTS];
