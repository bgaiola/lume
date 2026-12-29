import {
  type CustomerSession,
  type Session,
  type SessionDetailResponse,
  type SessionEventDetail,
  type SessionMetadata,
} from '@lume/protocol';
import { type Prisma } from '@prisma/client';

import { nameOf } from '../users/person';

/** What has to be read with a session to be able to show it. */
export const withHost = { hostUser: { select: { name: true, email: true } } } as const;
export type SessionRow = Prisma.SessionGetPayload<{ include: typeof withHost }>;

/** The same, and everything that happened in it, in order. */
export const withTimeline = {
  ...withHost,
  events: { orderBy: [{ at: 'asc' }, { seq: 'asc' }] },
} as const satisfies Prisma.SessionInclude;
export type SessionTimelineRow = Prisma.SessionGetPayload<{ include: typeof withTimeline }>;

/** What a session says about whoever gives it. */
export function hostNameOf({ hostName, hostUser }: SessionRow): string {
  return hostName ?? nameOf(hostUser);
}

/** All a customer may know. Written field by field, so that a new column stays inside. */
export function toCustomerSession(row: SessionRow): CustomerSession {
  return {
    id: row.id,
    code: row.code,
    status: row.status,
    hostUserId: row.hostUserId,
    organizationId: row.organizationId,
    clientName: row.clientName,
    startedAt: row.startedAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    metadata: row.metadata as SessionMetadata | null,
    hostName: hostNameOf(row),
    expiresAt: row.expiresAt.toISOString(),
  };
}

export function toSession(row: SessionRow): Session {
  return {
    ...toCustomerSession(row),
    outcome: row.outcome,
    summary: row.summary,
    rating: row.rating,
    externalRef: row.externalRef,
  };
}

export function toSessionDetail(row: SessionTimelineRow): SessionDetailResponse {
  return {
    session: toSession(row),
    notes: row.notes,
    ratingComment: row.ratingComment,
    events: row.events.map(({ id, at, actor, kind, detail }) => ({
      id,
      at: at.toISOString(),
      actor,
      kind,
      detail: detail as SessionEventDetail | null,
    })),
  };
}
