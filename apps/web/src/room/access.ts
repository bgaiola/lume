import {
  type HostTokenResponse,
  type SessionDetailResponse,
  type UpdateSessionRequest,
} from '@lume/protocol';
import { type ReportEvents } from '@lume/webrtc';

import { ApiClientError, type Requester } from '@/lib/api';

/**
 * Permission to work in a session: the technician's own account, or a link
 * from another program, which opens that session and nothing else.
 */
export interface RoomAccess {
  scope: 'account' | 'session';
  request: Requester;
}

const path = (code: string) => `/sessions/${encodeURIComponent(code)}`;

export const enterSession = (code: string, { request }: RoomAccess): Promise<HostTokenResponse> =>
  request(`${path(code)}/host-token`, { method: 'POST' });

export const readSession = (
  code: string,
  { request }: RoomAccess,
): Promise<SessionDetailResponse> => request(path(code));

export const updateSession = (
  code: string,
  { request }: RoomAccess,
  changes: UpdateSessionRequest,
): Promise<SessionDetailResponse> => request(path(code), { method: 'PATCH', body: changes });

/** For both people, and for good. */
export const endSession = (code: string, { request }: RoomAccess): Promise<unknown> =>
  request(`${path(code)}/end`, { method: 'POST' });

export const reportTo =
  (code: string, { request }: RoomAccess): ReportEvents =>
  async (events, { closing }) => {
    try {
      await request(`${path(code)}/events`, {
        method: 'POST',
        body: { events },
        keepalive: closing,
      });
      return 'saved';
    } catch (error) {
      const final =
        error instanceof ApiClientError &&
        error.statusCode >= 400 &&
        error.statusCode < 500 &&
        ![401, 408, 429].includes(error.statusCode);
      return final ? 'refused' : 'retry';
    }
  };
