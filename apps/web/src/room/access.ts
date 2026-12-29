import {
  type HostTokenResponse,
  type SessionDetailResponse,
  type UpdateSessionRequest,
} from '@lume/protocol';
import { type ReportEvents } from '@lume/webrtc';

import { ApiClientError, apiRequest } from '@/lib/api';

/**
 * Permission to work in a session: the technician's own account, or a link
 * from another program, which opens that session and nothing else.
 */
export interface RoomAccess {
  scope: 'account' | 'session';
  /** Read every time. An account's token is renewed while the session goes on. */
  token: () => string | null;
}

const path = (code: string) => `/sessions/${encodeURIComponent(code)}`;

export const enterSession = (code: string, access: RoomAccess): Promise<HostTokenResponse> =>
  apiRequest(`${path(code)}/host-token`, { method: 'POST', token: access.token() });

export const readSession = (code: string, access: RoomAccess): Promise<SessionDetailResponse> =>
  apiRequest(path(code), { token: access.token() });

export const updateSession = (
  code: string,
  access: RoomAccess,
  changes: UpdateSessionRequest,
): Promise<SessionDetailResponse> =>
  apiRequest(path(code), { method: 'PATCH', body: changes, token: access.token() });

/** For both people, and for good. */
export const endSession = (code: string, access: RoomAccess): Promise<unknown> =>
  apiRequest(`${path(code)}/end`, { method: 'POST', token: access.token() });

export const reportTo =
  (code: string, access: RoomAccess): ReportEvents =>
  async (events, { closing }) => {
    try {
      await apiRequest(`${path(code)}/events`, {
        method: 'POST',
        body: { events },
        token: access.token(),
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
