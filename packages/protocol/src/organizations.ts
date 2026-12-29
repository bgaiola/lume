import {
  cuidSchema,
  emailSchema,
  isoDateStringSchema,
  languageSchema,
  organizationRoleSchema,
  planSchema,
  slugSchema,
} from './common';
import { z } from './zod';

export const organizationSchema = z.object({
  id: cuidSchema,
  name: z.string().min(1).max(120),
  slug: slugSchema,
  plan: planSchema,
  createdAt: isoDateStringSchema,
});
export type Organization = z.infer<typeof organizationSchema>;

export const createOrganizationRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: slugSchema.optional(),
});
export type CreateOrganizationRequest = z.infer<typeof createOrganizationRequestSchema>;

export const updateOrganizationRequestSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  slug: slugSchema.optional(),
});
export type UpdateOrganizationRequest = z.infer<typeof updateOrganizationRequestSchema>;

/* -------------------------------------------------------------------------- */
/*  People                                                                     */
/* -------------------------------------------------------------------------- */

export const memberSchema = z.object({
  id: cuidSchema,
  email: emailSchema,
  name: z.string().nullable(),
  role: organizationRoleSchema,
  createdAt: isoDateStringSchema,
  lastSeenAt: isoDateStringSchema.nullable(),
  /** Whether they also need a code from their phone to sign in. */
  secondStep: z.boolean(),
});
export type Member = z.infer<typeof memberSchema>;

/** Whoever runs the company turns it off for somebody who has lost their phone. */
export const resetSecondStepRequestSchema = z.object({
  /** For the message that tells them. */
  language: languageSchema.default('es'),
});
export type ResetSecondStepRequest = z.input<typeof resetSecondStepRequestSchema>;
export const membersResponseSchema = z.object({ members: z.array(memberSchema) });
export type MembersResponse = z.infer<typeof membersResponseSchema>;

export const updateMemberRequestSchema = z.object({ role: organizationRoleSchema });
export type UpdateMemberRequest = z.infer<typeof updateMemberRequestSchema>;

export const invitationSchema = z.object({
  id: cuidSchema,
  email: emailSchema,
  role: organizationRoleSchema,
  invitedBy: z.string(),
  createdAt: isoDateStringSchema,
  expiresAt: isoDateStringSchema,
});
export type Invitation = z.infer<typeof invitationSchema>;
export const invitationsResponseSchema = z.object({ invitations: z.array(invitationSchema) });
export type InvitationsResponse = z.infer<typeof invitationsResponseSchema>;

export const createInvitationRequestSchema = z.object({
  email: emailSchema,
  /** The owner is whoever created the company. Nobody is invited as one. */
  role: z.enum(['ADMIN', 'TECHNICIAN']).default('TECHNICIAN'),
  /** Of the message. Nobody knows theirs yet, so it is the one of whoever invites. */
  language: languageSchema.default('es'),
});
export type CreateInvitationRequest = z.infer<typeof createInvitationRequestSchema>;

/** What the page behind an invitation link shows before accepting. */
export const invitationPreviewSchema = z.object({
  organizationName: z.string(),
  invitedBy: z.string(),
  email: emailSchema,
  role: organizationRoleSchema,
});
export type InvitationPreview = z.infer<typeof invitationPreviewSchema>;

/* -------------------------------------------------------------------------- */
/*  Keys for other programs                                                    */
/* -------------------------------------------------------------------------- */

export const apiKeySchema = z.object({
  id: cuidSchema,
  name: z.string(),
  /** First characters, enough to tell two keys apart. */
  prefix: z.string(),
  createdBy: z.string(),
  /** Who made it, also when they have left the company. Null once they erased their account. */
  createdById: cuidSchema.nullable(),
  createdAt: isoDateStringSchema,
  lastUsedAt: isoDateStringSchema.nullable(),
});
export type ApiKey = z.infer<typeof apiKeySchema>;
export const apiKeysResponseSchema = z.object({ apiKeys: z.array(apiKeySchema) });
export type ApiKeysResponse = z.infer<typeof apiKeysResponseSchema>;

export const createApiKeyRequestSchema = z.object({ name: z.string().trim().min(1).max(60) });
export type CreateApiKeyRequest = z.infer<typeof createApiKeyRequestSchema>;
export const createApiKeyResponseSchema = z.object({
  apiKey: apiKeySchema,
  /** Shown once. Only its fingerprint is stored. */
  secret: z.string(),
});
export type CreateApiKeyResponse = z.infer<typeof createApiKeyResponseSchema>;
