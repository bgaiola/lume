import { cuidSchema, emailSchema, isoDateStringSchema, sessionCodeSchema } from './common';
import { z } from './zod';

/* -------------------------------------------------------------------------- */
/*  Enums                                                                      */
/* -------------------------------------------------------------------------- */

export const sessionStatusSchema = z.enum(['PENDING', 'ACTIVE', 'ENDED', 'CANCELLED']);
export type SessionStatus = z.infer<typeof sessionStatusSchema>;

/** How the technician leaves the matter when the session is over. */
export const sessionOutcomeSchema = z.enum(['RESOLVED', 'PENDING', 'UNRESOLVED']);
export type SessionOutcome = z.infer<typeof sessionOutcomeSchema>;

/* -------------------------------------------------------------------------- */
/*  Metadata                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Free-form metadata about the end customer's environment, captured when
 * they join the session. All fields are optional and may be sniffed via
 * the user-agent client hints API or feature detection.
 */
export const sessionMetadataSchema = z.object({
  os: z.string().max(64).optional(),
  osVersion: z.string().max(32).optional(),
  browser: z.string().max(64).optional(),
  browserVersion: z.string().max(32).optional(),
  screenWidth: z.number().int().positive().optional(),
  screenHeight: z.number().int().positive().optional(),
  devicePixelRatio: z.number().positive().optional(),
  language: z.string().max(16).optional(),
  timezone: z.string().max(64).optional(),
});
export type SessionMetadata = z.infer<typeof sessionMetadataSchema>;

/* -------------------------------------------------------------------------- */
/*  Session DTOs                                                               */
/* -------------------------------------------------------------------------- */

export const sessionSchema = z.object({
  id: cuidSchema,
  code: sessionCodeSchema,
  status: sessionStatusSchema,
  hostUserId: cuidSchema,
  organizationId: cuidSchema.nullable(),
  clientName: z.string().nullable(),
  startedAt: isoDateStringSchema.nullable(),
  endedAt: isoDateStringSchema.nullable(),
  createdAt: isoDateStringSchema,
  metadata: sessionMetadataSchema.nullable(),
  /** Name of the technician, for a history shared by the whole team. */
  hostName: z.string(),
  expiresAt: isoDateStringSchema,
  outcome: sessionOutcomeSchema.nullable(),
  summary: z.string().nullable(),
  /** One to five, given by the customer at the end. */
  rating: z.number().int().min(1).max(5).nullable(),
  /** Reference in the program that opened the session, such as a ticket number. */
  externalRef: z.string().nullable(),
});
export type Session = z.infer<typeof sessionSchema>;

/* -------------------------------------------------------------------------- */
/*  Create session                                                             */
/* -------------------------------------------------------------------------- */

export const createSessionRequestSchema = z.object({
  clientName: z.string().trim().min(1).max(120).optional(),
});
export type CreateSessionRequest = z.infer<typeof createSessionRequestSchema>;

/**
 * ICE servers (STUN + TURN). Both sides of the call need these: the customer
 * gets them on join, the technician on create. Handing them only to the
 * customer left the technician unable to connect from a corporate network
 * that blocks direct peer traffic, which is exactly where support happens.
 */
export const iceServersSchema = z.array(
  z.object({
    urls: z.union([z.string(), z.array(z.string())]),
    username: z.string().optional(),
    credential: z.string().optional(),
  }),
);
export type IceServers = z.infer<typeof iceServersSchema>;

export const createSessionResponseSchema = z.object({
  session: sessionSchema,
  /**
   * URL the technician can copy to share with the customer. The end customer
   * opens this URL in a browser to start screen sharing.
   */
  joinUrl: z.string().url(),
  /**
   * Short-lived JWT that authorises this technician to host THIS session on
   * the signaling service. The plain access token is no longer accepted there:
   * it proves identity but not ownership of a session code.
   */
  hostToken: z.string(),
  hostTokenExpiresAt: isoDateStringSchema,
  /** ICE servers for the technician side of the connection. */
  iceServers: iceServersSchema,
  signalingUrl: z.string(),
});
export type CreateSessionResponse = z.infer<typeof createSessionResponseSchema>;

/* -------------------------------------------------------------------------- */
/*  Public session info (consumed by the end customer)                         */
/* -------------------------------------------------------------------------- */

export const sessionInfoResponseSchema = z.object({
  code: sessionCodeSchema,
  status: sessionStatusSchema,
  /** Name of the technician hosting the session, displayed to the customer. */
  hostName: z.string(),
  /** Optional organization name, shown next to the technician name. */
  organizationName: z.string().nullable(),
});
export type SessionInfoResponse = z.infer<typeof sessionInfoResponseSchema>;

/**
 * The part of a session its customer may see. Notes, result and references
 * belong to the technician's company and never travel here.
 */
export const customerSessionSchema = sessionSchema.omit({
  outcome: true,
  summary: true,
  rating: true,
  externalRef: true,
});
export type CustomerSession = z.infer<typeof customerSessionSchema>;

/* -------------------------------------------------------------------------- */
/*  Join (end customer)                                                        */
/* -------------------------------------------------------------------------- */

export const joinSessionRequestSchema = z.object({
  /** The customer-typed name displayed to the technician. */
  clientName: z.string().trim().min(1).max(120).optional(),
  metadata: sessionMetadataSchema.optional(),
  /** Token from an earlier visit to this session, to come back to the same seat. */
  previousToken: z.string().max(2048).optional(),
});
export type JoinSessionRequest = z.infer<typeof joinSessionRequestSchema>;

export const joinSessionResponseSchema = z.object({
  session: customerSessionSchema,
  /**
   * JWT the customer app passes to the signaling service so the relay can
   * match it to a session without an account. Valid while the session is.
   */
  joinToken: z.string(),
  joinTokenExpiresAt: isoDateStringSchema,
  /** Accepted by the rating route for a day after the session. */
  feedbackToken: z.string(),
  /** ICE servers (STUN + TURN) the WebRTC client should configure. */
  iceServers: iceServersSchema,
  signalingUrl: z.string(),
});
export type JoinSessionResponse = z.infer<typeof joinSessionResponseSchema>;

/* -------------------------------------------------------------------------- */
/*  Working in a session                                                       */
/* -------------------------------------------------------------------------- */

/** Everything the panel needs to enter, or come back to, a session it owns. */
export const hostTokenResponseSchema = z.object({
  session: sessionSchema,
  joinUrl: z.string().url(),
  hostToken: z.string(),
  hostTokenExpiresAt: isoDateStringSchema,
  iceServers: iceServersSchema,
  signalingUrl: z.string(),
});
export type HostTokenResponse = z.infer<typeof hostTokenResponseSchema>;

export const updateSessionRequestSchema = z.object({
  clientName: z.string().trim().min(1).max(120).nullable().optional(),
  outcome: sessionOutcomeSchema.nullable().optional(),
  summary: z.string().trim().max(4_000).nullable().optional(),
  notes: z.string().max(20_000).nullable().optional(),
});
export type UpdateSessionRequest = z.infer<typeof updateSessionRequestSchema>;

/** Somebody else of the company attends it from now on. Permissions start again. */
export const handOverSessionRequestSchema = z.object({ userId: cuidSchema });
export type HandOverSessionRequest = z.infer<typeof handOverSessionRequestSchema>;

/** Who can go on with a session. Nobody, when whoever attends it works alone. */
export const handOverPeopleResponseSchema = z.object({
  people: z.array(z.object({ id: cuidSchema, name: z.string(), email: emailSchema })),
});
export type HandOverPeopleResponse = z.infer<typeof handOverPeopleResponseSchema>;

/* -------------------------------------------------------------------------- */
/*  What happened in a session                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The record a company can show if anyone asks who allowed what. Permissions
 * are reported by the customer's own device, the only one that knows for sure.
 */
export const sessionEventKindSchema = z.enum([
  'SESSION_CREATED',
  'CUSTOMER_JOINED',
  'CUSTOMER_LEFT',
  'HANDED_OVER',
  'SESSION_ENDED',
  'SHARE_STARTED',
  'SHARE_STOPPED',
  'CONTROL_ALLOWED',
  'CONTROL_DENIED',
  'CONTROL_ENDED',
  'CAPTURE_ALLOWED',
  'CAPTURE_DENIED',
  'RECORD_ALLOWED',
  'RECORD_DENIED',
  'RECORD_ENDED',
  'DISPLAY_ALLOWED',
  'DISPLAY_DENIED',
  'CLIPBOARD_ALLOWED',
  'CLIPBOARD_DENIED',
  'CLIPBOARD_ENDED',
  'FILE_TO_CUSTOMER',
  'FILE_TO_TECHNICIAN',
  'VOICE_STARTED',
  'VOICE_ENDED',
  'RATED',
]);
export type SessionEventKind = z.infer<typeof sessionEventKindSchema>;

export const sessionActorSchema = z.enum(['TECHNICIAN', 'CUSTOMER', 'SYSTEM']);
export type SessionActor = z.infer<typeof sessionActorSchema>;

/** Never the content of what was typed, copied or sent. Only its name and size. */
export const sessionEventDetailSchema = z.object({
  fileName: z.string().max(200).optional(),
  fileSize: z.number().int().nonnegative().optional(),
  source: z.string().max(80).optional(),
  reason: z.string().max(80).optional(),
  /** The names of who attended it, who attends it now, and who decided it if it was not the first. */
  from: z.string().max(200).optional(),
  to: z.string().max(200).optional(),
  by: z.string().max(200).optional(),
});
export type SessionEventDetail = z.infer<typeof sessionEventDetailSchema>;

/** Kinds only the API itself may record. */
export const systemEventKinds = [
  'SESSION_CREATED',
  'CUSTOMER_JOINED',
  'HANDED_OVER',
  'SESSION_ENDED',
  'RATED',
] as const satisfies readonly SessionEventKind[];

export const reportSessionEventsRequestSchema = z.object({
  events: z
    .array(
      z.object({
        /** Made by the sender. Sending the same event twice records it once. */
        id: z.string().uuid(),
        at: isoDateStringSchema,
        kind: sessionEventKindSchema.exclude([...systemEventKinds]),
        detail: sessionEventDetailSchema.optional(),
      }),
    )
    .min(1)
    .max(50),
});
export type ReportSessionEventsRequest = z.infer<typeof reportSessionEventsRequestSchema>;
export type ReportedSessionEvent = ReportSessionEventsRequest['events'][number];

export const sessionEventSchema = z.object({
  id: z.string(),
  at: isoDateStringSchema,
  actor: sessionActorSchema,
  kind: sessionEventKindSchema,
  detail: sessionEventDetailSchema.nullable(),
});
export type SessionEvent = z.infer<typeof sessionEventSchema>;

export const sessionDetailResponseSchema = z.object({
  session: sessionSchema,
  notes: z.string().nullable(),
  ratingComment: z.string().nullable(),
  events: z.array(sessionEventSchema),
});
export type SessionDetailResponse = z.infer<typeof sessionDetailResponseSchema>;

export const rateSessionRequestSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1_000).optional(),
});
export type RateSessionRequest = z.infer<typeof rateSessionRequestSchema>;

/* -------------------------------------------------------------------------- */
/*  Listing                                                                    */
/* -------------------------------------------------------------------------- */

const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

export const listSessionsQuerySchema = z.object({
  status: sessionStatusSchema.optional(),
  /** Only sessions still open, or only finished ones. */
  open: flag.optional(),
  /** Part of the customer's name, the code, the reference or the summary. */
  q: z.string().trim().max(120).optional(),
  outcome: sessionOutcomeSchema.optional(),
  /** Only the caller's own sessions. */
  mine: flag.optional(),
  from: isoDateStringSchema.optional(),
  to: isoDateStringSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: cuidSchema.optional(),
});
export type ListSessionsQuery = z.infer<typeof listSessionsQuerySchema>;

export const listSessionsResponseSchema = z.object({
  sessions: z.array(sessionSchema),
  nextCursor: cuidSchema.nullable(),
});
export type ListSessionsResponse = z.infer<typeof listSessionsResponseSchema>;

/** The last thirty days, for the front page. */
export const sessionStatsResponseSchema = z.object({
  sessions: z.number().int(),
  minutes: z.number().int(),
  resolved: z.number().int(),
  /** Sessions with a result written down, resolved or not. */
  withOutcome: z.number().int(),
  ratings: z.number().int(),
  averageRating: z.number().nullable(),
});
export type SessionStatsResponse = z.infer<typeof sessionStatsResponseSchema>;
