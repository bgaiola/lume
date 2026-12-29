import {
  cuidSchema,
  emailSchema,
  isoDateStringSchema,
  languageSchema,
  organizationRoleSchema,
} from './common';
import { z } from './zod';

/* -------------------------------------------------------------------------- */
/*  Magic link                                                                 */
/* -------------------------------------------------------------------------- */

export const requestMagicLinkRequestSchema = z.object({
  email: emailSchema,
  /** The one on the screen where they are waiting for the message. */
  language: languageSchema.default('es'),
});
export type RequestMagicLinkRequest = z.infer<typeof requestMagicLinkRequestSchema>;

export const requestMagicLinkResponseSchema = z.object({
  ok: z.literal(true),
  /** Always true so the API does not leak whether the email is registered. */
  emailSent: z.literal(true),
});
export type RequestMagicLinkResponse = z.infer<typeof requestMagicLinkResponseSchema>;

export const magicLinkCallbackRequestSchema = z.object({
  token: z.string().min(20),
});
export type MagicLinkCallbackRequest = z.infer<typeof magicLinkCallbackRequestSchema>;

export const emailCodeRequestSchema = z.object({
  email: emailSchema,
  code: z.string().regex(/^[0-9]{6}$/),
});
export type EmailCodeRequest = z.infer<typeof emailCodeRequestSchema>;

/* -------------------------------------------------------------------------- */
/*  Auth session                                                               */
/* -------------------------------------------------------------------------- */

export const authenticatedUserSchema = z.object({
  id: cuidSchema,
  email: emailSchema,
  name: z.string().nullable(),
  avatarUrl: z.string().url().nullable(),
  organizationId: cuidSchema.nullable(),
  /** Null until the person belongs to a company. */
  role: organizationRoleSchema.nullable(),
  createdAt: isoDateStringSchema,
});
export type AuthenticatedUser = z.infer<typeof authenticatedUserSchema>;

/** What the history calls somebody who has erased their account. */
export const erasedAccountName = 'Cuenta eliminada';

export const authSessionSchema = z.object({
  user: authenticatedUserSchema,
  accessToken: z.string(),
  accessTokenExpiresAt: isoDateStringSchema,
});
export type AuthSession = z.infer<typeof authSessionSchema>;

/* -------------------------------------------------------------------------- */
/*  Second step                                                                */
/* -------------------------------------------------------------------------- */

/**
 * What whoever has the second step on gets after the code of the message. It
 * goes back with a code from their phone.
 */
export const secondStepNeededSchema = z.object({ secondStep: z.string().min(20) });
export type SecondStepNeeded = z.infer<typeof secondStepNeededSchema>;

/** Everything signing in can answer. */
export const signInResponseSchema = z.union([authSessionSchema, secondStepNeededSchema]);
export type SignInResponse = z.infer<typeof signInResponseSchema>;

/**
 * Six digits from the application on their phone, or one of the codes they
 * keep for when it is lost. People copy those from paper: spaces, hyphens and
 * small letters are fine.
 */
export const secondStepCodeSchema = z
  .string()
  .max(40)
  .transform((written) => written.replace(/[\s-]/g, '').toUpperCase())
  .pipe(z.string().regex(/^(?:[0-9]{6}|[2-9A-HJKMNP-Z]{10})$/));

/** Half of what signs somebody in: the other half was the code of the message. */
export const secondStepRequestSchema = z.object({
  ticket: z.string().min(20).max(2_000),
  code: secondStepCodeSchema,
  /** For the message that says a recovery code has been used. */
  language: languageSchema.default('es'),
});
export type SecondStepRequest = z.input<typeof secondStepRequestSchema>;

export const secondStepStateSchema = z.object({
  /** Null while it is off. */
  since: isoDateStringSchema.nullable(),
  recoveryCodesLeft: z.number().int().nonnegative(),
});
export type SecondStepState = z.infer<typeof secondStepStateSchema>;

/** What their application needs, to read with its camera or to write by hand. */
export const secondStepSetupResponseSchema = z.object({
  secret: z.string().regex(/^[A-Z2-7]{32}$/),
  uri: z.string().startsWith('otpauth://totp/'),
});
export type SecondStepSetupResponse = z.infer<typeof secondStepSetupResponseSchema>;

/** Turns it on, with a code that proves that their application has it. */
export const turnOnSecondStepRequestSchema = z.object({
  secret: secondStepSetupResponseSchema.shape.secret,
  code: secondStepCodeSchema,
  language: languageSchema.default('es'),
});
export type TurnOnSecondStepRequest = z.input<typeof turnOnSecondStepRequestSchema>;

/** To turn it off, or to get new recovery codes, an open panel is not enough. */
export const withSecondStepRequestSchema = z.object({
  code: secondStepCodeSchema,
  language: languageSchema.default('es'),
});
export type WithSecondStepRequest = z.input<typeof withSecondStepRequestSchema>;

/** Told once. */
export const recoveryCodesResponseSchema = z.object({ recoveryCodes: z.array(z.string()) });
export type RecoveryCodesResponse = z.infer<typeof recoveryCodesResponseSchema>;

/* -------------------------------------------------------------------------- */
/*  Devices                                                                    */
/* -------------------------------------------------------------------------- */

/** One place where this person is signed in. */
export const loginDeviceSchema = z.object({
  id: cuidSchema,
  /** The one making this request. */
  current: z.boolean(),
  /** Browser and system by their names, such as "Chrome · Windows". Empty when neither is known. */
  description: z.string(),
  createdAt: isoDateStringSchema,
  lastUsedAt: isoDateStringSchema,
});
export type LoginDevice = z.infer<typeof loginDeviceSchema>;
export const loginDevicesResponseSchema = z.object({ devices: z.array(loginDeviceSchema) });
export type LoginDevicesResponse = z.infer<typeof loginDevicesResponseSchema>;

export const updateMeRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
});
export type UpdateMeRequest = z.infer<typeof updateMeRequestSchema>;

/* -------------------------------------------------------------------------- */
/*  JWT payload                                                                */
/* -------------------------------------------------------------------------- */

export const accessTokenPayloadSchema = z.object({
  sub: cuidSchema,
  email: emailSchema,
  organizationId: cuidSchema.nullable(),
  type: z.literal('access'),
  /** The sign-in this token belongs to. Revoking it stops the token at once. */
  sid: cuidSchema,
});
export type AccessTokenPayload = z.infer<typeof accessTokenPayloadSchema>;

/** Whoever has it has read the message, and still owes the second step. */
export const secondStepTokenPayloadSchema = z.object({
  sub: cuidSchema,
  type: z.literal('second-step'),
});
export type SecondStepTokenPayload = z.infer<typeof secondStepTokenPayloadSchema>;

export const magicLinkTokenPayloadSchema = z.object({
  sub: emailSchema,
  type: z.literal('magic-link'),
  /** Random nonce so the same email cannot reuse a previous link's signature. */
  nonce: z.string().min(8),
});
export type MagicLinkTokenPayload = z.infer<typeof magicLinkTokenPayloadSchema>;

/**
 * Token minted for an end customer joining a session. Lives as long as the
 * session does, so a connection that drops can come back.
 */
export const joinTokenPayloadSchema = z.object({
  sub: z.string(),
  type: z.literal('session-join'),
  sessionCode: z.string(),
  sessionId: cuidSchema,
  /**
   * This customer, within this session. Their seat is theirs to take back
   * after a drop. Absent in tokens minted before it existed.
   */
  participant: z.string().min(8).max(64).optional(),
});
export type JoinTokenPayload = z.infer<typeof joinTokenPayloadSchema>;

/**
 * Short-lived token minted for the technician who owns a session, issued by
 * `POST /v1/sessions` at creation time.
 *
 * This exists because the plain access token says who you are but not which
 * session you may host. The signaling service used to take the session code
 * straight from the handshake, so any account could declare any code and take
 * over a stranger's session. The host token binds the two together: the code
 * is inside the signature, and the signaling service compares it against the
 * code declared in the handshake, exactly as it already did for the client.
 */
export const sessionHostTokenPayloadSchema = z.object({
  sub: cuidSchema,
  type: z.literal('session-host'),
  sessionCode: z.string(),
  sessionId: cuidSchema,
  organizationId: cuidSchema.nullable(),
  /** How many times the session had changed hands when this was given. */
  turn: z.number().int().nonnegative().default(0),
});
export type SessionHostTokenPayload = z.infer<typeof sessionHostTokenPayloadSchema>;

/**
 * Lets one technician work in one session without signing in to Lume. It is
 * what an integration opens from its own screens. Everything else in the
 * panel stays closed to it.
 */
export const sessionTechnicianTokenPayloadSchema = z.object({
  sub: cuidSchema,
  type: z.literal('session-technician'),
  sessionCode: z.string(),
  sessionId: cuidSchema,
});
export type SessionTechnicianTokenPayload = z.infer<typeof sessionTechnicianTokenPayloadSchema>;

/** Lets the customer rate a session that has already ended. */
export const sessionFeedbackTokenPayloadSchema = z.object({
  sub: z.string(),
  type: z.literal('session-feedback'),
  sessionId: cuidSchema,
});
export type SessionFeedbackTokenPayload = z.infer<typeof sessionFeedbackTokenPayloadSchema>;
