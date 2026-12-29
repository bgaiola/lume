import { type RoomAccess } from './access';

import { apiRequest } from '@/lib/api';

const key = (code: string) => `lume-acceso-${code}`;
const prefix = '#acceso=';

/**
 * Another program can open a session with a link that carries its own
 * permission, after the `#` so that it never reaches a server's records. It is
 * taken out of the address at once, and it lasts while this tab does.
 */
export function readLinkAccess(code: string): RoomAccess | null {
  const { hash, pathname, search } = window.location;
  if (hash.startsWith(prefix)) {
    sessionStorage.setItem(key(code), decodeURIComponent(hash.slice(prefix.length)));
    window.history.replaceState(window.history.state, '', pathname + search);
  }
  const token = sessionStorage.getItem(key(code));
  return token
    ? { scope: 'session', request: (path, options) => apiRequest(path, { ...options, token }) }
    : null;
}
