import { cuidSchema, emailSchema, isoDateStringSchema, sessionCodeSchema } from './common';
import { sessionOutcomeSchema, sessionStatusSchema } from './sessions';
import { z } from './zod';

/**
 * Opening Lume from another program.
 *
 * A ticket in an ERP needs three things: a session for the ticket, a link for
 * each person, and what came of it afterwards. The calling program identifies
 * itself with a key that belongs to one company, and only ever sees sessions
 * of that company.
 */
export const connectCreateSessionRequestSchema = z.object({
  /**
   * Who attends: the name on the session. The link is all they need, and all
   * they get. Being in the company is something they are invited to.
   */
  technician: z.object({
    email: emailSchema,
    name: z.string().trim().min(1).max(120),
  }),
  clientName: z.string().trim().min(1).max(120).optional(),
  externalRef: z.string().trim().min(1).max(120).optional(),
});
export type ConnectCreateSessionRequest = z.infer<typeof connectCreateSessionRequestSchema>;

export const connectSessionSchema = z.object({
  id: cuidSchema,
  code: sessionCodeSchema,
  status: sessionStatusSchema,
  clientName: z.string().nullable(),
  externalRef: z.string().nullable(),
  technicianName: z.string(),
  /** Give this one to the customer. */
  customerUrl: z.string().url(),
  createdAt: isoDateStringSchema,
  expiresAt: isoDateStringSchema,
  startedAt: isoDateStringSchema.nullable(),
  endedAt: isoDateStringSchema.nullable(),
  durationSeconds: z.number().int().nullable(),
  outcome: sessionOutcomeSchema.nullable(),
  summary: z.string().nullable(),
  rating: z.number().int().nullable(),
});
export type ConnectSession = z.infer<typeof connectSessionSchema>;

export const connectSessionResponseSchema = z.object({ session: connectSessionSchema });
export type ConnectSessionResponse = z.infer<typeof connectSessionResponseSchema>;

export const connectCreateSessionResponseSchema = connectSessionResponseSchema.extend({
  /**
   * Opens this session for the technician without signing in. It is a key:
   * open it for that person and do not store it.
   */
  technicianUrl: z.string().url(),
});
export type ConnectCreateSessionResponse = z.infer<typeof connectCreateSessionResponseSchema>;

export const connectListSessionsQuerySchema = z.object({
  externalRef: z.string().trim().min(1).max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: cuidSchema.optional(),
});
export type ConnectListSessionsQuery = z.infer<typeof connectListSessionsQuerySchema>;
export const connectListSessionsResponseSchema = z.object({
  sessions: z.array(connectSessionSchema),
  nextCursor: cuidSchema.nullable(),
});
export type ConnectListSessionsResponse = z.infer<typeof connectListSessionsResponseSchema>;
